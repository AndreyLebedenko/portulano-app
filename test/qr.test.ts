// Step 9.3: the QR encoder (src/app/qr.ts) against published and independently decoded values.
//
// Published values: the Reed–Solomon codewords of the standard tutorial example "HELLO WORLD" (1-M), the
// 15-bit format words of level M for the 8 masks, the 18-bit version words of versions 7–10, the byte
// capacities of level M. Golden matrices: the viewer-link codes below were decoded back to exactly their
// text with OpenCV's QRCodeDetector (an independent decoder) when this test was written; so were 64 other
// texts (every version 1–10 at its capacity and one byte less, Cyrillic, 40 random lengths).

import { describe, expect, it } from 'vitest';
import { MAX_VERSION, QUIET_ZONE, byteCapacity, drawQr, encodeQr, formatBits, reedSolomon, versionBits, type QrCode } from '../src/app/qr';

const bits = (v: number, n: number) => v.toString(2).padStart(n, '0');

/** Rows of a matrix as hex strings (bits from the left, the last digit padded with zeros). */
function rowsHex(qr: QrCode): string[] {
  const rows: string[] = [];
  for (let y = 0; y < qr.size; y++) {
    let s = '';
    for (let x = 0; x < qr.size; x++) s += qr.isDark(x, y) ? '1' : '0';
    s = s.padEnd(Math.ceil(qr.size / 4) * 4, '0');
    let h = '';
    for (let i = 0; i < s.length; i += 4) h += parseInt(s.slice(i, i + 4), 2).toString(16);
    rows.push(h);
  }
  return rows;
}

describe('building blocks, against published values', () => {
  it('Reed–Solomon: "HELLO WORLD", version 1-M (the tutorial example)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomon(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('format information of level M, masks 0–7', () => {
    const table = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
    table.forEach((expected, mask) => expect(bits(formatBits(mask), 15), `mask ${mask}`).toBe(expected));
  });

  it('version information of versions 7–10', () => {
    expect(bits(versionBits(7), 18)).toBe('000111110010010100');
    expect(bits(versionBits(8), 18)).toBe('001000010110111100');
    expect(bits(versionBits(9), 18)).toBe('001001101010011001');
    expect(bits(versionBits(10), 18)).toBe('001010010011010011');
  });

  it('byte capacity of level M, versions 1–10', () => {
    expect(Array.from({ length: MAX_VERSION }, (_, i) => byteCapacity(i + 1))).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  });
});

describe('version choice', () => {
  it('the smallest version that holds the bytes; the edge goes to the next one', () => {
    for (let v = 1; v <= MAX_VERSION; v++) {
      expect(encodeQr('x'.repeat(byteCapacity(v))).version, `capacity of ${v}`).toBe(v);
      if (v < MAX_VERSION) expect(encodeQr('x'.repeat(byteCapacity(v) + 1)).version).toBe(v + 1);
    }
  });

  it('counts UTF-8 bytes, not characters; too long is refused, not cut', () => {
    expect(encodeQr('я'.repeat(7)).version).toBe(1); // 14 bytes
    expect(encodeQr('я'.repeat(8)).version).toBe(2); // 16 bytes
    expect(() => encodeQr('x'.repeat(byteCapacity(MAX_VERSION) + 1))).toThrow(RangeError);
  });

  it('the link of a viewer (about 80 bytes) is version 5, 37 × 37 modules', () => {
    const qr = encodeQr('https://andreylebedenko.github.io/portulano-site/view.html#AbCdEfGhIjKlMnOpQrSt-_');
    expect(qr.version).toBe(5);
    expect(qr.size).toBe(37);
  });
});

describe('structure of the code', () => {
  for (const [name, text] of [['version 1', 'abc'], ['version 5', 'x'.repeat(80)], ['version 7', 'x'.repeat(110)], ['version 10', 'x'.repeat(200)]] as const) {
    it(`${name}: finders, timing, the dark module, both copies of the format word (and of the version word)`, () => {
      const qr = encodeQr(text);
      const n = qr.size;
      // Finder patterns (7 × 7: dark ring, light ring, 3 × 3 dark core) and their light separators.
      for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
        for (let dy = 0; dy < 7; dy++) {
          for (let dx = 0; dx < 7; dx++) {
            const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
            expect(qr.isDark(ox + dx, oy + dy), `finder ${ox},${oy} at ${dx},${dy}`).toBe(ring !== 2);
          }
        }
      }
      for (let i = 0; i < 8; i++) {
        expect(qr.isDark(7, i)).toBe(false);
        expect(qr.isDark(i, 7)).toBe(false);
      }
      // Timing patterns between the finders.
      for (let i = 8; i < n - 8; i++) {
        expect(qr.isDark(i, 6)).toBe(i % 2 === 0);
        expect(qr.isDark(6, i)).toBe(i % 2 === 0);
      }
      expect(qr.isDark(8, n - 8)).toBe(true);
      // The format word is in the code twice: around the top left finder and split between the other two.
      const word = formatBits(qr.mask);
      const bitAt = (xy: readonly (readonly [number, number])[]) => xy.reduce((acc, [x, y], i) => acc | ((qr.isDark(x, y) ? 1 : 0) << i), 0);
      const first: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
      const second: [number, number][] = [
        ...Array.from({ length: 8 }, (_, i) => [n - 1 - i, 8] as [number, number]),
        ...Array.from({ length: 7 }, (_, i) => [8, n - 7 + i] as [number, number]),
      ];
      expect(bitAt(first)).toBe(word);
      expect(bitAt(second)).toBe(word);
      if (qr.version >= 7) {
        const v = versionBits(qr.version);
        const a = Array.from({ length: 18 }, (_, i) => [n - 11 + (i % 3), Math.floor(i / 3)] as [number, number]);
        const b = Array.from({ length: 18 }, (_, i) => [Math.floor(i / 3), n - 11 + (i % 3)] as [number, number]);
        expect(bitAt(a)).toBe(v);
        expect(bitAt(b)).toBe(v);
      }
    });
  }

  it('the quiet zone and everything outside the code is light', () => {
    const qr = encodeQr('abc');
    expect(qr.isDark(-1, 0)).toBe(false);
    expect(qr.isDark(0, -1)).toBe(false);
    expect(qr.isDark(qr.size, 0)).toBe(false);
    expect(qr.isDark(0, qr.size)).toBe(false);
  });

  it('is deterministic; another text gives another code', () => {
    const a = rowsHex(encodeQr('https://example.org/view.html#one'));
    expect(rowsHex(encodeQr('https://example.org/view.html#one'))).toEqual(a);
    expect(rowsHex(encodeQr('https://example.org/view.html#two'))).not.toEqual(a);
  });
});

describe('golden matrices (decoded back with an independent decoder)', () => {
  it('https://example.org/view.html#AbCdEfGhIjKlMnOpQrSt-_ : version 4, mask 3', () => {
    const qr = encodeQr('https://example.org/view.html#AbCdEfGhIjKlMnOpQrSt-_');
    expect([qr.version, qr.mask, qr.size]).toEqual([4, 3, 33]);
    expect(rowsHex(qr)).toEqual([
      'fed4793f8', '82fc2f208', 'ba68482e8', 'ba9a82ae8', 'ba2a0fae8', '826818208', 'feaaaabf8', '009870800', 'b716eda58', 'bdc0bd368', 'a3c2c19d8',
      'f0d62a948', '5f083fd40', '2d44e2910', '7a41b8a80', 'd9d28e7e0', 'def53c6c0', '38b763ed0', '23d14c3b0', '148693080', '86c634070', '95f532068',
      '3f7eaf798', '44c4ba9d0', 'af6be3f90', '0087d18c0', 'fefc97a80', '8289158f0', 'ba1d43fa8', 'baa46c148', 'baa44a700', '8235db988', 'fedffd280',
    ]);
  });

  it('the link of the app on GitHub Pages: version 5, mask 6', () => {
    const qr = encodeQr('https://andreylebedenko.github.io/portulano-site/view.html#AbCdEfGhIjKlMnOpQrSt-_');
    expect([qr.version, qr.mask, qr.size]).toEqual([5, 6, 37]);
    expect(rowsHex(qr)).toEqual([
      'feb7076bf8', '82d0d6c208', 'babe94f2e8', 'ba444ddae8', 'ba93582ae8', '8272abca08', 'feaaaaabf8', '0003234800', '9f8e89ecb8', '6d960731b0',
      '43686d7fa8', 'f4cb6002f8', 'c2dc998b48', '5927a7f8d0', '43d97a56f8', 'a0968b0f78', 'af8596c220', '81789b1100', 'a37515d928', '3de80148c8',
      'a293c0b780', '70f71730a0', 'b61b497b58', 'adb07881e0', '8e8ca8d600', 'b11ab578c0', 'e2fef67ef8', '9945322b78', 'a3b41bcff8', '00871408b0',
      'fea75daa88', '82fe895880', 'bab395bf90', 'ba9a922678', 'ba05c79088', '824b6920b8', 'fe9e098d48',
    ]);
  });
});

describe('drawing', () => {
  function fakeCtx() {
    const rects: { fill: string; x: number; y: number; w: number; h: number }[] = [];
    const ctx = {
      fillStyle: '',
      fillRect(x: number, y: number, w: number, h: number) {
        rects.push({ fill: String(this.fillStyle), x, y, w, h });
      },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, rects };
  }

  it('white square first, then one black square per dark module, whole pixels, inside the quiet zone', () => {
    const qr = encodeQr('https://example.org/x');
    const { ctx, rects } = fakeCtx();
    const side = 500;
    drawQr(ctx, qr, side);
    expect(rects[0]).toEqual({ fill: '#fff', x: 0, y: 0, w: side, h: side });
    const dark = rects.slice(1);
    let modules = 0;
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.isDark(x, y)) modules++;
    expect(dark).toHaveLength(modules);
    const cell = dark[0]!.w;
    expect(cell).toBe(Math.floor(side / (qr.size + 2 * QUIET_ZONE)));
    for (const r of dark) {
      expect(r.fill).toBe('#000');
      expect([r.w, r.h]).toEqual([cell, cell]);
      expect(Number.isInteger(r.x) && Number.isInteger(r.y)).toBe(true);
      expect(r.x).toBeGreaterThanOrEqual(QUIET_ZONE * cell);
      expect(r.y).toBeGreaterThanOrEqual(QUIET_ZONE * cell);
      expect(r.x + cell).toBeLessThanOrEqual(side - QUIET_ZONE * cell);
      expect(r.y + cell).toBeLessThanOrEqual(side - QUIET_ZONE * cell);
    }
  });
});
