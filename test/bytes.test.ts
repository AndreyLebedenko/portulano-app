import { describe, expect, it } from 'vitest';
import { ByteReader, ByteWriter, zigzagDecode, zigzagEncode } from '../src/ink/bytes';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0').toUpperCase()).join(' ');

describe('varint (LEB128)', () => {
  it.each([
    [0, '00'],
    [1, '01'],
    [127, '7F'],
    [128, '80 01'],
    [300, 'AC 02'],
    [16383, 'FF 7F'],
    [16384, '80 80 01'],
    [2 ** 31, '80 80 80 80 08'],
    [2 ** 32 + 5, '85 80 80 80 10'],
  ])('%d → %s', (v, expected) => {
    const w = new ByteWriter(1);
    w.varint(v);
    const bytes = w.finish();
    expect(hex(bytes)).toBe(expected);
    expect(new ByteReader(bytes).varint()).toBe(v);
  });

  it('round-trips values above 2^32 up to 2^53 − 1', () => {
    for (const v of [2 ** 35 + 17, 2 ** 48 - 1, Number.MAX_SAFE_INTEGER]) {
      const w = new ByteWriter();
      w.varint(v);
      expect(new ByteReader(w.finish()).varint()).toBe(v);
    }
  });

  it('rejects negative and fractional values', () => {
    expect(() => new ByteWriter().varint(-1)).toThrow();
    expect(() => new ByteWriter().varint(1.5)).toThrow();
  });

  it('throws on truncated input', () => {
    expect(() => new ByteReader(new Uint8Array([0x80])).varint()).toThrow();
  });
});

describe('zigzag', () => {
  it.each([
    [0, 0],
    [-1, 1],
    [1, 2],
    [-2, 3],
    [2, 4],
    [-3, 5],
    [2 ** 31, 2 ** 32],
    [-(2 ** 31), 2 ** 32 - 1],
    [-(2 ** 40), 2 ** 41 - 1],
  ])('%d ↔ %d', (n, z) => {
    expect(zigzagEncode(n)).toBe(z);
    expect(zigzagDecode(z)).toBe(n);
  });

  it('round-trips through the writer for large magnitudes', () => {
    const values = [0, -1, 1, 12345678901, -12345678901, 2 ** 50, -(2 ** 50)];
    const w = new ByteWriter();
    for (const v of values) w.zigzag(v);
    const r = new ByteReader(w.finish());
    for (const v of values) expect(r.zigzag()).toBe(v);
    expect(r.remaining).toBe(0);
  });
});

describe('fixed-size fields are little-endian', () => {
  it('u32, f32, f64', () => {
    const w = new ByteWriter();
    w.u32(0x1e5bd8ff);
    w.f32(2);
    w.f64(0.25);
    expect(hex(w.finish())).toBe('FF D8 5B 1E 00 00 00 40 00 00 00 00 00 00 D0 3F');
  });
});
