import { describe, expect, it } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import { fnv1a64 } from '../src/model/hash';
import { canPlace, unionRects } from '../src/model/growth';
import {
  TEST_CANVASES,
  TEST_POINTS_MAX,
  TEST_POINTS_MIN,
  TEST_SEED,
  TEST_STROKES_PER_CANVAS,
  generateTestCanvas,
  testCanvasRect,
} from '../src/model/testPage';

describe('К-5 test page generator', () => {
  it('30 canvases × 2000 strokes', () => {
    expect(TEST_CANVASES).toBe(30);
    const s = generateTestCanvas(TEST_SEED, 0);
    expect(s).toHaveLength(TEST_STROKES_PER_CANVAS);
    expect(TEST_STROKES_PER_CANVAS).toBe(2000);
    for (const k of s) {
      expect(k.points.length).toBeGreaterThanOrEqual(TEST_POINTS_MIN);
      expect(k.points.length).toBeLessThanOrEqual(TEST_POINTS_MAX);
    }
  });

  it('points per stroke: 20–50, mean ≈ 35 (realistic iPad strokes)', () => {
    expect([TEST_POINTS_MIN, TEST_POINTS_MAX]).toEqual([20, 50]);
    const s = generateTestCanvas(TEST_SEED, 0);
    const mean = s.reduce((n, k) => n + k.points.length, 0) / s.length;
    expect(mean).toBeGreaterThan(33);
    expect(mean).toBeLessThan(37);
    expect(Math.min(...s.map((k) => k.points.length))).toBe(20);
    expect(Math.max(...s.map((k) => k.points.length))).toBe(50);
  });

  it('deterministic: same seed → identical bytes; another seed or canvas → different', () => {
    const a = fnv1a64(encodeInk(generateTestCanvas(TEST_SEED, 3)));
    expect(fnv1a64(encodeInk(generateTestCanvas(TEST_SEED, 3)))).toBe(a);
    expect(fnv1a64(encodeInk(generateTestCanvas(TEST_SEED + 1, 3)))).not.toBe(a);
    expect(fnv1a64(encodeInk(generateTestCanvas(TEST_SEED, 4)))).not.toBe(a);
  });

  it('strokes lie inside the block; decode(encode) returns them exactly', () => {
    const s = generateTestCanvas(TEST_SEED, 7, 300);
    const r = testCanvasRect(7);
    for (const k of s) for (const p of k.points) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(r.w);
      expect(p.y).toBeLessThanOrEqual(r.h);
    }
    expect(decodeInk(encodeInk(s))).toEqual(s);
  });

  it('layout: blocks do not overlap and the page fits under the ceiling', () => {
    const rects = Array.from({ length: TEST_CANVASES }, (_, i) => testCanvasRect(i));
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!, b = rects[j]!;
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
      }
    expect(canPlace(rects.slice(1), rects[0]!)).toBe(true);
    expect(unionRects(rects)).toEqual({ x: 0, y: 0, w: 6 * 640 + 5 * 80, h: 5 * 420 + 4 * 80 });
  });
});
