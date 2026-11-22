import { describe, expect, it } from 'vitest';
import { crc32 } from '../src/format/crc32';
import { readZip, writeZip, ZipError } from '../src/format/zip';
import { DEFLATE_WBPAGE_BASE64 } from './fixtures/deflateWbpage';

const enc = new TextEncoder();
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

function sample(): Uint8Array {
  return writeZip([
    { name: 'manifest.json', data: enc.encode('{"a":1}') },
    { name: 'objects/x.ink', data: new Uint8Array([0x57, 0x49, 0x4e, 0x4b, 1, 0]) },
    { name: 'пусто.bin', data: new Uint8Array(0) },
  ]);
}

/** Offset of the first central directory record. */
function cdOffset(z: Uint8Array): number {
  const v = new DataView(z.buffer, z.byteOffset);
  return v.getUint32(z.length - 22 + 16, true);
}

describe('crc32', () => {
  it('matches the standard check values', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
    expect(crc32(enc.encode('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });
});

describe('zip writer and reader', () => {
  it('write → read gives the same entries', async () => {
    const files = await readZip(sample());
    expect([...files.keys()]).toEqual(['manifest.json', 'objects/x.ink', 'пусто.bin']);
    expect(new TextDecoder().decode(files.get('manifest.json'))).toBe('{"a":1}');
    expect([...files.get('objects/x.ink')!]).toEqual([0x57, 0x49, 0x4e, 0x4b, 1, 0]);
    expect(files.get('пусто.bin')!.length).toBe(0);
  });

  it('is deterministic and stored: headers as in APPNOTE, data uncompressed in place', () => {
    const a = sample();
    expect(a).toEqual(sample());
    const v = new DataView(a.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    expect(v.getUint16(8, true)).toBe(0); // method: stored
    expect(v.getUint16(12, true)).toBe(0x21); // 1980-01-01
    expect(v.getUint32(14, true)).toBe(crc32(enc.encode('{"a":1}')));
    expect(new TextDecoder().decode(a.subarray(30, 43))).toBe('manifest.json');
    expect(new TextDecoder().decode(a.subarray(43, 50))).toBe('{"a":1}');
  });

  it('reads the empty archive', async () => {
    expect((await readZip(writeZip([]))).size).toBe(0);
  });

  it('reads deflate entries, data descriptors and directory entries (archive made by bsdtar)', async () => {
    const files = await readZip(fromBase64(DEFLATE_WBPAGE_BASE64));
    expect([...files.keys()].sort()).toEqual(
      [
        'annotations.ink',
        'manifest.json',
        'notes.txt',
        'objects/6f1c2a3b-0000-4000-8000-000000000001.ink',
        'objects/6f1c2a3b-0000-4000-8000-000000000002.ink',
      ].sort(),
    );
    expect(new TextDecoder().decode(files.get('notes.txt'))).toBe('unknown file, ignored by readers. '.repeat(200));
    expect(files.get('objects/6f1c2a3b-0000-4000-8000-000000000001.ink')!.length).toBe(59);
  });

  it('rejects a corrupted byte in stored data (CRC)', async () => {
    const z = sample();
    z[45] ^= 0x01; // inside {"a":1}
    await expect(readZip(z)).rejects.toThrow(/CRC/);
  });

  it('rejects a corrupted byte in deflate data (CRC or inflate error)', async () => {
    const z = fromBase64(DEFLATE_WBPAGE_BASE64);
    // notes.txt is the last entry: flip a byte in its compressed data, just before the central directory.
    z[cdOffset(z) - 30] ^= 0x10;
    await expect(readZip(z)).rejects.toThrow(ZipError);
  });

  it('rejects a CRC mismatch recorded in the central directory', async () => {
    const z = sample();
    const o = cdOffset(z);
    z[o + 16] ^= 0xff;
    await expect(readZip(z)).rejects.toThrow(/CRC/);
  });

  it('rejects non-zip input and truncated archives', async () => {
    await expect(readZip(new Uint8Array(0))).rejects.toThrow(/не является zip/);
    await expect(readZip(enc.encode('hello, this is not a zip archive at all'))).rejects.toThrow(/не является zip/);
    const z = sample();
    await expect(readZip(z.subarray(0, z.length - 5))).rejects.toThrow(ZipError);
    await expect(readZip(z.subarray(40))).rejects.toThrow(ZipError);
  });

  it('rejects unsupported methods, encryption, wrong sizes and duplicate names', async () => {
    const patchCd = (off: number, f: (v: DataView, o: number) => void) => {
      const z = sample();
      f(new DataView(z.buffer), cdOffset(z) + off);
      return z;
    };
    await expect(readZip(patchCd(0, (v, o) => v.setUint16(o + 10, 12, true)))).rejects.toThrow(/метод сжатия 12/);
    await expect(readZip(patchCd(0, (v, o) => v.setUint16(o + 8, 0x0801, true)))).rejects.toThrow(/зашифрованный/);
    await expect(readZip(patchCd(0, (v, o) => v.setUint32(o + 24, 8, true)))).rejects.toThrow(/неверный размер/);
    await expect(readZip(patchCd(0, (v, o) => v.setUint32(o + 20, 1 << 30, true)))).rejects.toThrow(/за пределы/);
    expect(() => writeZip([{ name: 'a', data: new Uint8Array(1) }, { name: 'a', data: new Uint8Array(1) }])).toThrow(/повторяющееся/);
  });
});
