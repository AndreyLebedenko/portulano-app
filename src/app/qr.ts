// QR code encoder for the viewer link of a show (step 9.3, К-19): the QR code on the screen for the
// viewers in the room. No dependencies. What it does (ISO/IEC 18004): byte mode (the text as UTF-8),
// error correction level M, versions 1–10 (the longest text is 213 bytes; the viewer link is about 80),
// the mask with the lowest penalty. Longer text is refused with a RangeError, not cut.
//
// The structure follows the standard: data codewords → Reed–Solomon blocks (GF(256), polynomial 0x11D)
// → interleaving → function patterns (finders, timing, alignment, format and version information) →
// zigzag placement → the best of the 8 masks. `reedSolomon`, `formatBits`, `versionBits` are exported
// for the tests, which check them against published values.

/** Error correction blocks of level M per version: EC codewords per block and [block count, data codewords per block] groups. */
const BLOCKS_M: readonly { ec: number; groups: readonly (readonly [number, number])[] }[] = [
  { ec: 10, groups: [[1, 16]] }, // version 1
  { ec: 16, groups: [[1, 28]] },
  { ec: 26, groups: [[1, 44]] },
  { ec: 18, groups: [[2, 32]] },
  { ec: 24, groups: [[2, 43]] },
  { ec: 16, groups: [[4, 27]] },
  { ec: 18, groups: [[4, 31]] },
  { ec: 22, groups: [[2, 38], [2, 39]] },
  { ec: 22, groups: [[3, 36], [2, 37]] },
  { ec: 26, groups: [[4, 43], [1, 44]] }, // version 10
];

/** Centres of the alignment patterns per version (index 0: version 1, none). */
const ALIGNMENT: readonly (readonly number[])[] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export const MAX_VERSION = BLOCKS_M.length;

function dataCodewords(version: number): number {
  return BLOCKS_M[version - 1]!.groups.reduce((s, [n, d]) => s + n * d, 0);
}

/** How many bytes of text fit in a version (level M, byte mode). */
export function byteCapacity(version: number): number {
  const countBits = version <= 9 ? 8 : 16;
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits) / 8);
}

// ---------- Reed–Solomon over GF(256) ----------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

/** Generator polynomial of degree `degree` without its leading 1: coefficients from x^(degree-1) down to x^0. */
function generator(degree: number): number[] {
  const g = new Array<number>(degree).fill(0);
  g[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      g[j] = gfMul(g[j]!, root);
      if (j + 1 < degree) g[j]! ^= g[j + 1]!;
    }
    root = gfMul(root, 2);
  }
  return g;
}

/** The `ecLength` error correction codewords of `data` (remainder of data·x^ecLength divided by the generator). */
export function reedSolomon(data: readonly number[], ecLength: number): number[] {
  const g = generator(ecLength);
  const rem = new Array<number>(ecLength).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < ecLength; i++) rem[i]! ^= gfMul(g[i]!, factor);
  }
  return rem;
}

// ---------- format and version information ----------

/** The 15 format bits (level M = 00, then the mask number), BCH(15,5) and masked with 0x5412. */
export function formatBits(mask: number): number {
  const data = (0 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** The 18 version bits (versions 7 and up), BCH(18,6). */
export function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

// ---------- the code ----------

export interface QrCode {
  readonly version: number;
  /** Modules per side (17 + 4 × version). */
  readonly size: number;
  readonly mask: number;
  /** Is the module dark; outside the code it is light (the quiet zone). */
  isDark(x: number, y: number): boolean;
}

const bit = (v: number, i: number): boolean => ((v >>> i) & 1) === 1;

/** Encodes the text. Throws RangeError when it does not fit in version 10 (213 bytes). */
export function encodeQr(text: string): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (bytes.length <= byteCapacity(v)) {
      version = v;
      break;
    }
  }
  if (version === 0) throw new RangeError(`QR: ${bytes.length} bytes do not fit (at most ${byteCapacity(MAX_VERSION)})`);

  const codewords = interleave(version, dataStream(version, bytes));
  return build(version, codewords);
}

/** Mode, length, bytes, terminator and padding: the data codewords of the version. */
function dataStream(version: number, bytes: Uint8Array): number[] {
  const bits: number[] = [];
  const push = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capacity = dataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length)); // terminator
  while (bits.length % 8 !== 0) bits.push(0);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!;
    out.push(b);
  }
  for (let pad = 0xec; out.length < dataCodewords(version); pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

/** Splits the data into blocks, adds the error correction of each and interleaves them (data first, then correction). */
function interleave(version: number, data: number[]): number[] {
  const { ec, groups } = BLOCKS_M[version - 1]!;
  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const d = data.slice(at, at + size);
      at += size;
      blocks.push({ data: d, ec: reedSolomon(d, ec) });
    }
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.ec[i]!);
  return out;
}

function build(version: number, codewords: number[]): QrCode {
  const size = 17 + 4 * version;
  const modules = new Uint8Array(size * size);
  const fixed = new Uint8Array(size * size); // function modules: never masked, never filled with data
  const at = (x: number, y: number) => y * size + x;
  const setFunction = (x: number, y: number, dark: boolean) => {
    modules[at(x, y)] = dark ? 1 : 0;
    fixed[at(x, y)] = 1;
  };

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  // Finder patterns with their separators.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(x, y, dist !== 2 && dist !== 4);
      }
    }
  }
  // Alignment patterns (not over the finders).
  const centres = ALIGNMENT[version - 1]!;
  for (let i = 0; i < centres.length; i++) {
    for (let j = 0; j < centres.length; j++) {
      const last = centres.length - 1;
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFunction(centres[i]! + dx, centres[j]! + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  // Version information.
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, bit(bits, i));
      setFunction(b, a, bit(bits, i));
    }
  }

  const drawFormat = (mask: number) => {
    const bits = formatBits(mask);
    for (let i = 0; i <= 5; i++) setFunction(8, i, bit(bits, i));
    setFunction(8, 7, bit(bits, 6));
    setFunction(8, 8, bit(bits, 7));
    setFunction(7, 8, bit(bits, 8));
    for (let i = 9; i < 15; i++) setFunction(14 - i, 8, bit(bits, i));
    for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, bit(bits, i));
    for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, bit(bits, i));
    setFunction(8, size - 8, true); // the always dark module
  };
  drawFormat(0); // reserves the places

  // Data: zigzag over pairs of columns from the bottom right, skipping the vertical timing column.
  let k = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!fixed[at(x, y)] && k < totalBits) {
          modules[at(x, y)] = (codewords[k >>> 3]! >>> (7 - (k & 7))) & 1;
          k++;
        }
      }
    }
  }

  const applyMask = (mask: number) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (fixed[at(x, y)] || !maskCondition(mask, x, y)) continue;
        modules[at(x, y)] ^= 1;
      }
    }
  };

  let best = 0;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask);
    drawFormat(mask);
    const p = penalty(modules, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      best = mask;
    }
    applyMask(mask); // undo
  }
  applyMask(best);
  drawFormat(best);

  return {
    version,
    size,
    mask: best,
    isDark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && modules[at(x, y)] === 1,
  };
}

function maskCondition(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return ((((x * y) % 2) + ((x * y) % 3)) % 2) === 0;
    default:
      return ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0;
  }
}

/** The four penalty rules of the standard: runs of 5+, 2×2 blocks, finder-like patterns, imbalance of dark and light. */
function penalty(m: Uint8Array, size: number): number {
  let total = 0;
  const get = (x: number, y: number) => m[y * size + x]!;
  // Rule 1 (rows and columns) and rule 3 (1:1:3:1:1 with four light modules on a side).
  const finderA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const finderB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let dir = 0; dir < 2; dir++) {
    for (let a = 0; a < size; a++) {
      const line = (i: number) => (dir === 0 ? get(i, a) : get(a, i));
      let run = 1;
      for (let i = 1; i < size; i++) {
        if (line(i) === line(i - 1)) {
          run++;
          if (run === 5) total += 3;
          else if (run > 5) total += 1;
        } else run = 1;
      }
      for (let i = 0; i + 11 <= size; i++) {
        let isA = true;
        let isB = true;
        for (let j = 0; j < 11; j++) {
          const v = line(i + j);
          if (v !== finderA[j]) isA = false;
          if (v !== finderB[j]) isB = false;
        }
        if (isA) total += 40;
        if (isB) total += 40;
      }
    }
  }
  // Rule 2.
  for (let y = 0; y + 1 < size; y++) {
    for (let x = 0; x + 1 < size; x++) {
      const c = get(x, y);
      if (c === get(x + 1, y) && c === get(x, y + 1) && c === get(x + 1, y + 1)) total += 3;
    }
  }
  // Rule 4.
  let dark = 0;
  for (const v of m) dark += v;
  const percent = (dark * 100) / (size * size);
  total += 10 * Math.floor(Math.abs(percent - 50) / 5);
  return total;
}

/** Quiet zone around the code, in modules (the standard asks for 4). */
export const QUIET_ZONE = 4;

/**
 * Draws the code on a 2D canvas context, black on white, the quiet zone included, into a square of
 * `side` pixels at (0, 0). Whole pixels per module keep the edges sharp for a camera.
 */
export function drawQr(ctx: CanvasRenderingContext2D, qr: QrCode, side: number): void {
  const total = qr.size + 2 * QUIET_ZONE;
  const cell = Math.max(1, Math.floor(side / total));
  const offset = Math.floor((side - cell * total) / 2);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, side, side);
  ctx.fillStyle = '#000';
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.isDark(x, y)) ctx.fillRect(offset + (x + QUIET_ZONE) * cell, offset + (y + QUIET_ZONE) * cell, cell, cell);
    }
  }
}
