import { describe, expect, it } from 'vitest';
import { ActiveStroke } from '../src/ink/activeStroke';
import { encodeInk, decodeInk } from '../src/ink/codec';
import { eraserHits, sampleSegment, strokeOutline } from '../src/ink/geometry';
import { Tool, chooseQuantStep, strokeBBox, type InkPoint, type Stroke } from '../src/ink/stroke';
import { extrapolate } from '../src/input/extrapolate';
import { InputProcessor } from '../src/input/processor';
import type { InputEvent, InputPoint } from '../src/input/types';
import { summarize } from '../src/app/diagnostics';

const ip = (x: number, y: number, t: number): InkPoint => ({ x, y, pressure: 0.5, t });

describe('ActiveStroke: predicted points never reach the stroke', () => {
  it('finish() returns only real points', () => {
    const a = new ActiveStroke({ tool: Tool.Pen, color: 0xff, widthPx: 4 }, 2);
    a.add([ip(0, 0, 1000), ip(1, 0, 1008)]);
    a.predict([ip(1.5, 0, 1016)]);
    expect(a.renderPoints().map((p) => p.x)).toEqual([0, 1, 1.5]);
    a.add([ip(2, 0, 1016)]);
    expect(a.renderPoints().map((p) => p.x)).toEqual([0, 1, 2]); // old prediction dropped
    a.predict([ip(9, 9, 1032)]);
    const s = a.finish()!;
    expect(s.points.map((p) => p.x)).toEqual([0, 1, 2]);
    expect(s.points.map((p) => p.t)).toEqual([0, 8, 16]); // relative to the first point
    expect(s.quantStep).toBe(chooseQuantStep(2));
    expect(s.width).toBe(2); // 4 px at ×2 → 2 local units
  });

  it('end to end: pen events → active stroke → encoded file contain no predicted point', () => {
    const proc = new InputProcessor();
    const a = new ActiveStroke({ tool: Tool.Pen, color: 0xff, widthPx: 4 }, 1);
    const predictedXs: number[] = [];
    const feed = (evs: InputEvent[]) => {
      for (const e of evs) {
        if (e.type === 'penDown') a.add(e.points);
        if (e.type === 'penMove') {
          a.add(e.points);
          a.predict(e.predicted);
          predictedXs.push(...e.predicted.map((p) => p.x));
        }
      }
    };
    const P = (x: number, t: number): InputPoint => ({ x, y: x / 2, pressure: 0.6, t, pointerType: 'pen' });
    feed(proc.handle({ phase: 'down', id: 1, pointerType: 'pen', points: [P(0, 0)], t: 0 }));
    for (let i = 1; i <= 10; i++) feed(proc.handle({ phase: 'move', id: 1, pointerType: 'pen', points: [P(i * 3, i * 8)], t: i * 8 }));
    feed(proc.handle({ phase: 'up', id: 1, pointerType: 'pen', points: [P(30, 90)], t: 90 }));
    expect(predictedXs.length).toBeGreaterThan(0);
    const s = a.finish()!;
    expect(s.points.map((p) => p.x)).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30]);
    const [d] = decodeInk(encodeInk([s]));
    expect(d!.points).toHaveLength(11);
    expect(Math.max(...d!.points.map((p) => p.x))).toBeLessThanOrEqual(30 + s.quantStep / 2);
  });

  it('no points → no stroke', () => {
    expect(new ActiveStroke({ tool: 0, color: 0, widthPx: 2 }, 1).finish()).toBeNull();
  });

  it('extrapolate output is a separate array from history', () => {
    const h = [{ ...ip(0, 0, 0), pointerType: 'pen' as const }, { ...ip(1, 0, 8), pointerType: 'pen' as const }];
    const pred = extrapolate(h);
    expect(h).toHaveLength(2);
    expect(pred).toHaveLength(1);
  });
});

describe('eraser hit-test', () => {
  const s: Stroke = {
    tool: Tool.Pen,
    color: 0,
    width: 4, // half-width 2
    quantStep: 1 / 16,
    points: [ip(0, 0, 0), ip(100, 0, 10), ip(100, 100, 20)],
  };

  it('hits within radius + half width of a segment, misses beyond', () => {
    expect(eraserHits(s, 50, 7, 5)).toBe(true); // 7 ≤ 5 + 2
    expect(eraserHits(s, 50, 7.01, 5)).toBe(false);
    expect(eraserHits(s, 50, -6.99, 5)).toBe(true);
    expect(eraserHits(s, 107, 50, 5)).toBe(true); // second segment
    expect(eraserHits(s, 50, 50, 5)).toBe(false); // inside the corner, far from both segments
  });

  it('segment ends: distance to the endpoint, not to the infinite line', () => {
    expect(eraserHits(s, -7, 0, 5)).toBe(true);
    expect(eraserHits(s, -7.01, 0, 5)).toBe(false);
    expect(eraserHits(s, 100, 107.01, 5)).toBe(false);
  });

  it('single-point stroke is a dot', () => {
    const dot: Stroke = { ...s, points: [ip(10, 10, 0)] };
    expect(eraserHits(dot, 13, 14, 3)).toBe(true); // 5 ≤ 3 + 2
    expect(eraserHits(dot, 13, 14.1, 3)).toBe(false);
  });

  it('works at deep-zoom scales (tiny local units)', () => {
    const tiny: Stroke = { ...s, width: 4e-4, points: [ip(1000, 1000, 0), ip(1000.001, 1000, 1)] };
    expect(eraserHits(tiny, 1000.0005, 1000.00069, 5e-4)).toBe(true);
    expect(eraserHits(tiny, 1000.0005, 1000.00071, 5e-4)).toBe(false);
  });

  it('sampleSegment covers a fast eraser move with steps ≤ step', () => {
    const pts = sampleSegment(0, 0, 100, 0, 10);
    expect(pts).toHaveLength(10);
    expect(pts[pts.length - 1]).toEqual([100, 0]);
    expect(sampleSegment(5, 5, 5, 5, 10)).toEqual([[5, 5]]);
  });
});

describe('stroke geometry', () => {
  it('bbox includes half the width', () => {
    const s: Stroke = { tool: 0, color: 0, width: 2, quantStep: 1, points: [ip(-3, 4, 0), ip(5, -1, 1)] };
    expect(strokeBBox(s)).toEqual({ minX: -4, minY: -2, maxX: 6, maxY: 5 });
  });

  it('outline is scale-invariant (same shape at ×1 and in deep-zoom units)', () => {
    const pts = [ip(0, 0, 0), ip(10, 3, 1), ip(20, 0, 2), ip(30, 5, 3)];
    const a = strokeOutline({ points: pts, width: 4, complete: true });
    const k = 1e-4;
    const b = strokeOutline({ points: pts.map((p) => ({ ...p, x: 5000 + p.x * k, y: -7000 + p.y * k })), width: 4 * k, complete: true });
    expect(a.length).toBeGreaterThan(8);
    expect(b.length).toBe(a.length);
    for (let i = 0; i < a.length; i += 2) {
      expect((b[i]! - 5000) / k).toBeCloseTo(a[i]!, 3);
      expect((b[i + 1]! + 7000) / k).toBeCloseTo(a[i + 1]!, 3);
    }
  });
});

describe('diagnostics summary', () => {
  it('mean and p95 (nearest rank)', () => {
    const s = summarize(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(s.mean).toBe(50.5);
    expect(s.p95).toBe(95);
    expect(summarize([]).n).toBe(0);
  });
});
