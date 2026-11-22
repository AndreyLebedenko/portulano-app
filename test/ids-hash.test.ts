import { afterEach, describe, expect, it, vi } from 'vitest';
import { fnv1a64 } from '../src/model/hash';
import { newId } from '../src/model/ids';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newId (getRandomValues, never randomUUID)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('works in a non-secure context: only getRandomValues exists, randomUUID is never called', () => {
    const getRandomValues = vi.fn((a: Uint8Array) => {
      for (let i = 0; i < a.length; i++) a[i] = (i * 37 + 11) & 0xff;
      return a;
    });
    const randomUUID = vi.fn(() => {
      throw new Error('randomUUID is not available over http://');
    });
    vi.stubGlobal('crypto', { getRandomValues, randomUUID });
    const id = newId();
    expect(id).toMatch(UUID_V4);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(randomUUID).not.toHaveBeenCalled();
  });

  it('is a v4 UUID built from the random bytes (version and variant bits set)', () => {
    expect(newId((a) => a.fill(0))).toBe('00000000-0000-4000-8000-000000000000');
    expect(newId((a) => a.fill(0xff))).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  it('real ids are unique', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newId()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });
});

/** Reference FNV-1a 64 with BigInt. */
function refFnv(bytes: Uint8Array): string {
  let h = 0xcbf29ce484222325n;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

const enc = (s: string) => new TextEncoder().encode(s);

describe('fnv1a64', () => {
  it('published test vectors', () => {
    expect(fnv1a64(enc(''))).toBe('cbf29ce484222325');
    expect(fnv1a64(enc('a'))).toBe('af63dc4c8601ec8c');
    expect(fnv1a64(enc('foobar'))).toBe('85944171f73967e8');
  });

  it('matches a BigInt reference on random data', () => {
    let seed = 12345;
    for (let n = 0; n < 50; n++) {
      const bytes = new Uint8Array(n * 37 + 1);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
      expect(fnv1a64(bytes)).toBe(refFnv(bytes));
    }
  });

  it('one changed byte changes the hash', () => {
    const a = new Uint8Array(1000).fill(7);
    const b = a.slice();
    b[500] = 8;
    expect(fnv1a64(a)).not.toBe(fnv1a64(b));
  });
});
