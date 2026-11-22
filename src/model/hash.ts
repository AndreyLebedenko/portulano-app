// FNV-1a, 64 bit, synchronous. Used for contentHash of encoded .ink (Р-6.5).
// The 64-bit state is kept as two uint32 halves; multiplication by the FNV prime
// 2^40 + 0x1b3 is done as h·0x1b3 + (h << 40) modulo 2^64.

const PRIME_LOW = 0x1b3;
const TWO_32 = 0x1_0000_0000;

export function fnv1a64(bytes: Uint8Array): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ bytes[i]!) >>> 0;
    const t = lo * PRIME_LOW; // < 2^41, exact in float64
    const carry = Math.floor(t / TWO_32);
    hi = (Math.imul(hi, PRIME_LOW) + carry + (lo << 8)) >>> 0;
    lo = t >>> 0;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}
