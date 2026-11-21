// Stroke outline (perfect-freehand) and eraser hit-testing. Pure, no DOM.

import { getStroke } from 'perfect-freehand';
import type { InkPoint, Stroke } from './stroke';

export interface OutlineInput {
  points: readonly { x: number; y: number; pressure: number }[];
  width: number;
  /** true for a finished stroke (end cap / taper applied). */
  complete: boolean;
  /** Simulate pressure from velocity (mouse, no real pressure). */
  simulatePressure?: boolean;
}

/** perfect-freehand works in a fixed numeric regime: points are normalized so the stroke width is NOMINAL. */
const NOMINAL = 16;

/**
 * Outline polygon as flat [x0, y0, x1, y1, ...] in the same units as the input points.
 * Points are translated and scaled so perfect-freehand always sees width = NOMINAL,
 * which keeps any absolute thresholds inside the library scale-invariant (deep zoom).
 */
export function strokeOutline(input: OutlineInput): Float64Array {
  const pts = input.points;
  if (pts.length === 0 || !(input.width > 0)) return new Float64Array(0);
  const ox = pts[0]!.x;
  const oy = pts[0]!.y;
  const k = NOMINAL / input.width;
  const norm = pts.map((p) => [(p.x - ox) * k, (p.y - oy) * k, p.pressure]);
  const outline = getStroke(norm, {
    size: NOMINAL,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.4,
    simulatePressure: input.simulatePressure ?? false,
    last: input.complete,
  });
  const out = new Float64Array(outline.length * 2);
  const inv = input.width / NOMINAL;
  for (let i = 0; i < outline.length; i++) {
    out[i * 2] = ox + outline[i]![0]! * inv;
    out[i * 2 + 1] = oy + outline[i]![1]! * inv;
  }
  return out;
}

/** Squared distance from point (px,py) to segment (ax,ay)-(bx,by). */
export function distSqPointSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return dx * dx + dy * dy;
}

/**
 * Does an eraser of radius `radius` (local units) centred at (x, y) touch the stroke?
 * The stroke is its polyline thickened by width / 2. A one-point stroke is a dot.
 */
export function eraserHits(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const reach = radius + stroke.width / 2;
  const reach2 = reach * reach;
  const pts: readonly InkPoint[] = stroke.points;
  if (pts.length === 1) {
    const dx = pts[0]!.x - x;
    const dy = pts[0]!.y - y;
    return dx * dx + dy * dy <= reach2;
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (distSqPointSegment(x, y, a.x, a.y, b.x, b.y) <= reach2) return true;
  }
  return false;
}

/**
 * Points along the eraser path from (x0,y0) to (x1,y1) spaced at most `step` apart
 * (inclusive of the end, exclusive of the start), so a fast eraser does not skip strokes.
 */
export function sampleSegment(x0: number, y0: number, x1: number, y1: number, step: number): [number, number][] {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(d / step));
  const out: [number, number][] = [];
  for (let i = 1; i <= n; i++) out.push([x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
  return out;
}
