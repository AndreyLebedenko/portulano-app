// Minimal zip (PKWARE APPNOTE) for .wbpage (Р-2.1).
// Writing: entries are STORED (no compression), fixed timestamp 1980-01-01 00:00,
// UTF-8 names — the output depends only on the entries, byte for byte.
// Reading: through the central directory (so local headers with data descriptors,
// as written by streaming tools, are fine); methods stored (0) and deflate (8,
// via DecompressionStream('deflate-raw')); CRC-32 and sizes are checked.
// Not supported (rejected): zip64, encryption, multi-disk archives.

import { crc32 } from './crc32';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export class ZipError extends Error {
  override name = 'ZipError';
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const EOCD_SIZE = 22;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const VERSION = 20; // 2.0
/** MS-DOS date of 1980-01-01 (time 00:00:00 is 0). */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const utf8 = new TextEncoder();

/** Stored zip of `entries` in the given order. Names must be unique. */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  const names = new Set<string>();
  const parts: { name: Uint8Array; data: Uint8Array; crc: number; offset: number }[] = [];
  let offset = 0;
  for (const e of entries) {
    if (names.has(e.name)) throw new ZipError(`повторяющееся имя в архиве: ${e.name}`);
    names.add(e.name);
    const name = utf8.encode(e.name);
    parts.push({ name, data: e.data, crc: crc32(e.data), offset });
    offset += 30 + name.length + e.data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const p of parts) cdSize += 46 + p.name.length;
  if (parts.length > 0xffff || cdStart + cdSize > 0xffffffff) throw new ZipError('архив слишком велик (zip64 не поддерживается)');

  const out = new Uint8Array(cdStart + cdSize + EOCD_SIZE);
  const v = new DataView(out.buffer);
  let o = 0;
  for (const p of parts) {
    v.setUint32(o, SIG_LOCAL, true);
    v.setUint16(o + 4, VERSION, true);
    v.setUint16(o + 6, FLAG_UTF8, true);
    v.setUint16(o + 8, METHOD_STORED, true);
    v.setUint16(o + 10, 0, true); // time
    v.setUint16(o + 12, DOS_DATE, true);
    v.setUint32(o + 14, p.crc, true);
    v.setUint32(o + 18, p.data.length, true);
    v.setUint32(o + 22, p.data.length, true);
    v.setUint16(o + 26, p.name.length, true);
    v.setUint16(o + 28, 0, true); // extra
    out.set(p.name, o + 30);
    out.set(p.data, o + 30 + p.name.length);
    o += 30 + p.name.length + p.data.length;
  }
  for (const p of parts) {
    v.setUint32(o, SIG_CENTRAL, true);
    v.setUint16(o + 4, VERSION, true); // made by: MS-DOS, 2.0
    v.setUint16(o + 6, VERSION, true);
    v.setUint16(o + 8, FLAG_UTF8, true);
    v.setUint16(o + 10, METHOD_STORED, true);
    v.setUint16(o + 12, 0, true);
    v.setUint16(o + 14, DOS_DATE, true);
    v.setUint32(o + 16, p.crc, true);
    v.setUint32(o + 20, p.data.length, true);
    v.setUint32(o + 24, p.data.length, true);
    v.setUint16(o + 28, p.name.length, true);
    // extra, comment, disk start, internal and external attributes: 0
    v.setUint32(o + 42, p.offset, true);
    out.set(p.name, o + 46);
    o += 46 + p.name.length;
  }
  v.setUint32(o, SIG_EOCD, true);
  v.setUint16(o + 8, parts.length, true);
  v.setUint16(o + 10, parts.length, true);
  v.setUint32(o + 12, cdSize, true);
  v.setUint32(o + 16, cdStart, true);
  return out;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function findEocd(v: DataView): number {
  const min = Math.max(0, v.byteLength - EOCD_SIZE - 0xffff);
  for (let o = v.byteLength - EOCD_SIZE; o >= min; o--) {
    if (v.getUint32(o, true) === SIG_EOCD && o + EOCD_SIZE + v.getUint16(o + 20, true) === v.byteLength) return o;
  }
  return -1;
}

/**
 * Entries of a zip archive by name (directory entries are skipped). Throws ZipError
 * on anything that is not a readable zip: no end record, bad offsets, unsupported
 * method, CRC or size mismatch, duplicate names.
 */
export async function readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = v.byteLength >= EOCD_SIZE ? findEocd(v) : -1;
  if (eocd < 0) throw new ZipError('файл не является zip-архивом');
  const disk = v.getUint16(eocd + 4, true);
  const cdDisk = v.getUint16(eocd + 6, true);
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdStart = v.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0 || v.getUint16(eocd + 8, true) !== count) throw new ZipError('многотомные zip-архивы не поддерживаются');
  if (count === 0xffff || cdSize === 0xffffffff || cdStart === 0xffffffff) throw new ZipError('zip64 не поддерживается');
  if (cdStart + cdSize > eocd) throw new ZipError('повреждён каталог zip-архива');

  const decoder = new TextDecoder();
  const out = new Map<string, Uint8Array>();
  let o = cdStart;
  for (let i = 0; i < count; i++) {
    if (o + 46 > eocd || v.getUint32(o, true) !== SIG_CENTRAL) throw new ZipError('повреждён каталог zip-архива');
    const flags = v.getUint16(o + 8, true);
    const method = v.getUint16(o + 10, true);
    const crc = v.getUint32(o + 16, true);
    const compSize = v.getUint32(o + 20, true);
    const size = v.getUint32(o + 24, true);
    const nameLen = v.getUint16(o + 28, true);
    const extraLen = v.getUint16(o + 30, true);
    const commentLen = v.getUint16(o + 32, true);
    const local = v.getUint32(o + 42, true);
    if (o + 46 + nameLen > eocd) throw new ZipError('повреждён каталог zip-архива');
    const name = decoder.decode(bytes.subarray(o + 46, o + 46 + nameLen));
    o += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & FLAG_ENCRYPTED) throw new ZipError(`зашифрованный файл в архиве: ${name}`);
    if (out.has(name)) throw new ZipError(`повторяющееся имя в архиве: ${name}`);
    if (local + 30 > cdStart || v.getUint32(local, true) !== SIG_LOCAL) throw new ZipError(`повреждён заголовок файла ${name}`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (start + compSize > cdStart) throw new ZipError(`файл ${name} выходит за пределы архива`);
    const raw = bytes.subarray(start, start + compSize);
    let data: Uint8Array;
    if (method === METHOD_STORED) {
      data = raw.slice();
    } else if (method === METHOD_DEFLATE) {
      try {
        data = await inflateRaw(raw);
      } catch (e) {
        throw new ZipError(`не удалось распаковать ${name}: ${String(e)}`);
      }
    } else {
      throw new ZipError(`метод сжатия ${method} не поддерживается (${name})`);
    }
    if (data.length !== size) throw new ZipError(`неверный размер файла ${name}: ${data.length} вместо ${size}`);
    if (crc32(data) !== crc) throw new ZipError(`неверная контрольная сумма (CRC-32) файла ${name}`);
    out.set(name, data);
  }
  return out;
}
