// Synthetic handwriting for normalization tests: simple letter shapes as
// polylines in zone coordinates (y down). `h` is the true x-height, `base` the true
// baseline; every letter is ~0.9 h wide and advances the pen by 1.1 h.

import type { InkPoint, Stroke } from '../../src/ink/stroke';

type P = [number, number];

const toStroke = (pts: P[], width = 4): Stroke => ({
  tool: 0,
  color: 0x1d1d1fff,
  width,
  quantStep: 1 / 16,
  points: pts.map(([x, y], i): InkPoint => ({ x, y, pressure: 0.5, t: i * 8 })),
});

function line(a: P, b: P, n = 12): P[] {
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n] as P);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, n = 32): P[] {
  return Array.from({ length: n + 1 }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)] as P);
}

/** Strokes of one letter whose left edge is at x. */
function letter(ch: string, x: number, base: number, h: number): P[][] {
  const cx = x + 0.45 * h;
  switch (ch) {
    case 'o':
      return [ellipse(cx, base - h / 2, 0.42 * h, h / 2)];
    case 'n': // body only: up, arch, down
      return [[...line([x, base], [x, base - h]), ...line([x, base - h], [x + 0.9 * h, base - h]), ...line([x + 0.9 * h, base - h], [x + 0.9 * h, base])]];
    case 'l': // ascender: twice the body
      return [line([cx, base - 2 * h], [cx, base], 24)];
    case 'd': // body + ascender on the right
      return [ellipse(cx - 0.05 * h, base - h / 2, 0.38 * h, h / 2), line([x + 0.85 * h, base - 2 * h], [x + 0.85 * h, base], 24)];
    case 'y': // у: v and a descender of 0.8 h
      return [line([x, base - h], [cx, base]), line([x + 0.9 * h, base - h], [x + 0.1 * h, base + 0.8 * h], 20)];
    case 'p': // р: descender stem + bowl
      return [line([x, base - h], [x, base + 0.8 * h], 20), ellipse(cx, base - h / 2, 0.42 * h, h / 2)];
    case ',':
      return [line([cx, base - 0.08 * h], [cx - 0.12 * h, base + 0.35 * h], 6)];
    case '.':
      return [[[cx, base - 0.04 * h], [cx + 0.03 * h, base]]];
    case '-':
      return [line([x, base - 0.5 * h], [x + 0.6 * h, base - 0.5 * h], 8)];
    default:
      throw new Error(`no letter ${ch}`);
  }
}

/** A stroke through the given points (zone coordinates). */
export const strokeOf = (pts: P[], width = 4): Stroke => toStroke(pts, width);

/** A straight stroke from (x0, y0) to (x1, y1). */
export function bar(x0: number, y0: number, x1: number, y1: number): Stroke {
  return toStroke(line([x0, y0], [x1, y1]));
}

/** A word written in the zone: letters left to right from x0. */
export function word(text: string, opts: { x0?: number; base?: number; h?: number; width?: number } = {}): Stroke[] {
  const { x0 = 20, base = 150, h = 50, width = 4 } = opts;
  const out: Stroke[] = [];
  let x = x0;
  for (const ch of text) {
    for (const pts of letter(ch, x, base, h)) out.push(toStroke(pts, width));
    x += ch === ',' || ch === '.' ? 0.5 * h : 1.1 * h;
  }
  return out;
}
