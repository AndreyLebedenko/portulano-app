// Normalization of a handwritten word from the input zone (Р-5.4, М-12). Pure and
// deterministic, no ML: bbox of the strokes, baseline estimate, scale.
//
// Baseline rule. A horizontal line at height y is crossed by the strokes of the
// word some number of times. The main body of a word (x-height band) is crossed by
// every letter, ascenders and descenders only by some letters, so this crossing
// profile is highest in the body. The body is the run of rows around the highest
// one whose crossing count is at least CORE_DENSITY of the maximum; its lower edge
// is the baseline, its height the main height of the word. Ascenders (б, д, l) and
// descenders (у, р, a comma) do not change the baseline or the scale. Crossings,
// unlike point counts, do not depend on writing speed and are not dominated by
// horizontal strokes (the arch of п, a bar of т).
//
// Scale: the main height becomes X_HEIGHT page units. A small mark (dot, comma,
// dash written alone: ink lower than SMALL_MARK of the zone x-height) has no body
// to measure; it gets the zone's nominal scale and sits on the zone's guide line.

import { chooseQuantStep, type InkPoint, type Stroke } from '../ink/stroke';
import { PAGE_SCALE } from '../view/camera';
import { X_HEIGHT, type InkGlyph } from './textFlow';

/** Guides of the input zone, in zone coordinates (screen px, y down). */
export interface ZoneMetrics {
  /** y of the guide baseline. */
  baseline: number;
  /** Nominal x-height the guides suggest, px. */
  xHeight: number;
}

/** Distance between the rows of the crossing profile, fraction of the zone x-height. */
export const ROW_STEP = 1 / 16;
/** A row belongs to the body when it is crossed at least this fraction of the maximum. */
export const CORE_DENSITY = 0.65;
/** Ink lower than this fraction of the zone x-height is a small mark (dot, comma, dash). */
export const SMALL_MARK = 0.45;
/** The body is never taken lower than this fraction of the zone x-height (guards the scale). */
export const MIN_CORE = 0.3;

export interface Body {
  /** Upper edge of the body (mean line), zone y. */
  top: number;
  /** Lower edge of the body: the baseline, zone y. */
  bottom: number;
}

/** How many times the strokes cross the horizontal line at y (a segment counts when min < y ≤ max). */
export function crossings(strokes: readonly Stroke[], y: number): number {
  let n = 0;
  for (const s of strokes) {
    const p = s.points;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1]!.y;
      const b = p[i]!.y;
      if ((a < y && y <= b) || (b < y && y <= a)) n++;
    }
  }
  return n;
}

/**
 * Body of the word between minY and maxY (see the file header), rows every `step`.
 * Deterministic: of equal maxima the upper row is taken.
 */
export function wordBody(strokes: readonly Stroke[], minY: number, maxY: number, step: number, coreDensity = CORE_DENSITY): Body {
  const n = Math.max(1, Math.ceil((maxY - minY) / step));
  const prof: number[] = [];
  for (let k = 0; k < n; k++) prof.push(crossings(strokes, minY + (k + 0.5) * step));
  let peak = 0;
  for (let k = 1; k < n; k++) if (prof[k]! > prof[peak]!) peak = k;
  if (prof[peak] === 0) return { top: minY, bottom: maxY }; // dots only
  const limit = prof[peak]! * coreDensity;
  let lo = peak;
  let hi = peak;
  while (lo > 0 && prof[lo - 1]! >= limit) lo--;
  while (hi < n - 1 && prof[hi + 1]! >= limit) hi++;
  return { top: minY + lo * step, bottom: Math.min(maxY, minY + (hi + 1) * step) };
}

export interface Normalized {
  glyph: InkGlyph;
  /** Zone y taken as the baseline and the main height (for tests and diagnostics). */
  baseline: number;
  mainHeight: number;
  scale: number;
}

/**
 * Strokes written in the zone (zone coordinates) → one InkGlyph: x from the ink's
 * left edge, y from the baseline, the main height scaled to X_HEIGHT. Null for no ink.
 */
export function normalizeWord(strokes: readonly Stroke[], zone: ZoneMetrics): Normalized | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (minX === Infinity) return null;
  const zx = zone.xHeight;
  let baseline: number;
  let mainHeight: number;
  if (maxY - minY < SMALL_MARK * zx) {
    baseline = zone.baseline;
    mainHeight = zx;
  } else {
    const body = wordBody(strokes, minY, maxY, zx * ROW_STEP);
    baseline = body.bottom;
    mainHeight = Math.max(body.bottom - body.top, MIN_CORE * zx);
  }
  const scale = X_HEIGHT / mainHeight;
  const quantStep = chooseQuantStep(Math.max(1 / scale, PAGE_SCALE.max));
  const map = (p: InkPoint): InkPoint => ({ ...p, x: (p.x - minX) * scale, y: (p.y - baseline) * scale });
  const out: Stroke[] = strokes
    .filter((s) => s.points.length > 0)
    .map((s) => ({ ...s, width: Math.fround(s.width * scale), quantStep, points: s.points.map(map) }));
  return { glyph: { type: 'ink', strokes: out, width: (maxX - minX) * scale }, baseline, mainHeight, scale };
}
