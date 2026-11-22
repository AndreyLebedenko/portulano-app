import { describe, expect, it } from 'vitest';
import { LASSO_INSIDE_FRACTION, deleteSelected, lassoHits, lassoSelect, moveSelected, pointInPolygon, strokesBBox } from '../src/ink/lasso';
import type { Stroke } from '../src/ink/stroke';

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];
// "C" shape: the notch (4..10, 4..6) is outside.
const cShape = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 4 },
  { x: 4, y: 4 },
  { x: 4, y: 6 },
  { x: 10, y: 6 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

/** Stroke through the given points. */
const st = (pts: [number, number][], quantStep = 1 / 64): Stroke => ({
  tool: 0,
  color: 0xff0000ff,
  width: 1,
  quantStep,
  points: pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i })),
});

describe('point in polygon', () => {
  it('convex', () => {
    expect(pointInPolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(pointInPolygon({ x: 0.001, y: 9.999 }, square)).toBe(true);
    expect(pointInPolygon({ x: 10.01, y: 5 }, square)).toBe(false);
    expect(pointInPolygon({ x: -1, y: -1 }, square)).toBe(false);
  });

  it('concave', () => {
    expect(pointInPolygon({ x: 2, y: 5 }, cShape)).toBe(true);
    expect(pointInPolygon({ x: 7, y: 5 }, cShape)).toBe(false); // in the notch
    expect(pointInPolygon({ x: 7, y: 8 }, cShape)).toBe(true);
  });

  it('the polygon is closed implicitly (lasso closes on pen up)', () => {
    const open = square.slice(); // last → first edge not repeated
    expect(pointInPolygon({ x: 1, y: 5 }, open)).toBe(true);
  });
});

describe('lasso rule: MORE than half of the points inside', () => {
  it('the rule is a constant: one half', () => {
    expect(LASSO_INSIDE_FRACTION).toBe(0.5);
  });

  it('3 of 4 inside → selected; 2 of 4 (exactly half) → not; 1 of 4 → not', () => {
    expect(lassoHits(st([[1, 1], [2, 2], [3, 3], [20, 20]]), square)).toBe(true);
    expect(lassoHits(st([[1, 1], [2, 2], [20, 20], [30, 30]]), square)).toBe(false);
    expect(lassoHits(st([[1, 1], [20, 20], [30, 30], [40, 40]]), square)).toBe(false);
  });

  it('a stroke crossing the lasso with one point inside is not selected (not "any point")', () => {
    const crossing = st([[-5, 5], [5, 5], [15, 5]]);
    expect(lassoHits(crossing, square)).toBe(false);
    const dot = st([[5, 5]]);
    expect(lassoHits(dot, square)).toBe(true);
  });

  it('degenerate lasso (fewer than 3 points) selects nothing', () => {
    expect(lassoHits(st([[1, 1]]), square.slice(0, 2))).toBe(false);
  });

  it('selection keeps list order and respects concave outlines', () => {
    const a = st([[1, 1], [2, 1]]);
    const inNotch = st([[6, 5], [8, 5]]);
    const b = st([[2, 8], [8, 8]]);
    expect(lassoSelect([a, inNotch, b], cShape)).toEqual([a, b]);
  });
});

describe('moving and deleting the lasso selection', () => {
  const a = st([[1, 1], [2, 2]], 1 / 128);
  const b = st([[5, 5], [6, 6]], 1 / 4);
  const c = st([[9, 9], [9, 10]]);

  it('move: points of the selected strokes shift; quantStep, order and other strokes unchanged', () => {
    const { strokes, moved } = moveSelected([a, b, c], new Set([b]), 10.5, -3.25);
    expect(strokes[0]).toBe(a);
    expect(strokes[2]).toBe(c);
    expect(strokes[1]!.points.map((p) => [p.x, p.y])).toEqual([[15.5, 1.75], [16.5, 2.75]]);
    expect(strokes[1]!.quantStep).toBe(1 / 4);
    expect(strokes[1]!.width).toBe(b.width);
    expect(moved).toEqual([strokes[1]]);
    expect(b.points[0]!.x).toBe(5); // the original is not mutated (undo restores it)
  });

  it('delete removes only the selected strokes', () => {
    expect(deleteSelected([a, b, c], new Set([a, c]))).toEqual([b]);
  });

  it('selection rectangle = union bbox', () => {
    expect(strokesBBox([a, c])).toEqual({ minX: 0.5, minY: 0.5, maxX: 9.5, maxY: 10.5 });
    expect(strokesBBox([])).toBeNull();
  });
});
