// К-5 test page: 30 canvases × 2000 strokes, generated deterministically from a
// seed. Generated one canvas at a time so the caller can spread it over frames
// and show progress. Pure.

import { Tool, chooseQuantStep, type InkPoint, type Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';

export const TEST_SEED = 20_261_122;
/**
 * Bump whenever the generated content changes: a test page stored by an older
 * generator is then regenerated instead of loaded.
 */
export const TEST_GENERATOR_VERSION = 2;
export const TEST_COLS = 6;
export const TEST_ROWS = 5;
export const TEST_CANVASES = TEST_COLS * TEST_ROWS;
export const TEST_STROKES_PER_CANVAS = 2000;
export const TEST_CANVAS_W = 640;
export const TEST_CANVAS_H = 420;
const GAP = 80;
/**
 * Points per generated stroke (inclusive range, uniform): mean ≈ 35, like real iPad
 * data (1584 points in 46 strokes ≈ 34 per stroke).
 */
export const TEST_POINTS_MIN = 20;
export const TEST_POINTS_MAX = 50;

const COLORS = [0x1d1d1fff, 0x1e5bd8ff, 0xd62d2dff, 0x1f8a3aff];
const WIDTHS = [1, 2, 4];

/** Deterministic PRNG (mulberry32), values in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function testCanvasRect(index: number): Rect {
  const col = index % TEST_COLS;
  const row = Math.floor(index / TEST_COLS);
  return { x: col * (TEST_CANVAS_W + GAP), y: row * (TEST_CANVAS_H + GAP), w: TEST_CANVAS_W, h: TEST_CANVAS_H };
}

/**
 * Strokes of test canvas `index`: short wiggly strokes ("handwriting") spread over
 * the block. Coordinates are snapped to the quantization grid, so decode(encode(s))
 * returns exactly the generated values.
 */
export function generateTestCanvas(seed: number, index: number, strokes = TEST_STROKES_PER_CANVAS): Stroke[] {
  const r = mulberry32((seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
  const q = chooseQuantStep(1);
  const snap = (v: number) => Math.round(v / q) * q;
  const out: Stroke[] = [];
  for (let i = 0; i < strokes; i++) {
    const n = TEST_POINTS_MIN + Math.floor(r() * (TEST_POINTS_MAX - TEST_POINTS_MIN + 1));
    let x = 10 + r() * (TEST_CANVAS_W - 20);
    let y = 10 + r() * (TEST_CANVAS_H - 20);
    let dir = r() * Math.PI * 2;
    const pts: InkPoint[] = [];
    let t = 0;
    for (let k = 0; k < n; k++) {
      pts.push({ x: snap(x), y: snap(y), pressure: Math.round((0.3 + 0.6 * r()) * 255) / 255, t });
      dir += (r() - 0.5) * 1.2;
      x = Math.min(TEST_CANVAS_W - 2, Math.max(2, x + Math.cos(dir) * 2.5));
      y = Math.min(TEST_CANVAS_H - 2, Math.max(2, y + Math.sin(dir) * 2.5));
      t += 8;
    }
    out.push({
      tool: Tool.Pen,
      color: COLORS[Math.floor(r() * COLORS.length)]!,
      width: WIDTHS[Math.floor(r() * WIDTHS.length)]!,
      quantStep: q,
      points: pts,
    });
  }
  return out;
}
