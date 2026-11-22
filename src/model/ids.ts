// Object, page and device identifiers.
// crypto.randomUUID is NOT used: it exists only in a secure context, and the
// prototype is opened on the iPad over plain http:// in the LAN. getRandomValues
// is available everywhere.

export type RandomFill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array;

/** Reads the global `crypto` at call time (tests stub it). */
const cryptoFill: RandomFill = (bytes) => {
  crypto.getRandomValues(bytes);
  return bytes;
};

/** Random RFC 4122 version 4 UUID string built from getRandomValues. */
export function newId(fill: RandomFill = cryptoFill): string {
  const b = fill(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10xx
  let h = '';
  for (const x of b) h += x.toString(16).padStart(2, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
