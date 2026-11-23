// Normalization of a handwritten word from the input zone (Р-5.4, М-12, author's
// decision of 23.11.2026). Pure and deterministic, no ML.
//
// The word goes into the line "as written": ONE scale for every word,
// X_HEIGHT / zone.xHeight (the zone's x-height guide becomes the line's x-height), and
// ONE baseline, the zone's guide. So the size and the height of every mark in the
// line are proportional to what was written against the guides: a one-letter word
// and a long word written at the same size come out equal, a dot stays on the line,
// a comma hangs below it, ascenders and descenders keep their written length. The
// shape of the word is never measured (estimating the scale from each word's own
// shape gave a spread of 3× between short words). Only x is relative to the word:
// x = 0 is the left edge of its ink.

import { chooseQuantStep, type InkPoint, type Stroke } from '../ink/stroke';
import { PAGE_SCALE } from '../view/camera';
import { X_HEIGHT, type InkGlyph } from './textFlow';

/** Guides of the input zone, in zone coordinates (screen px, y down). */
export interface ZoneMetrics {
  /** y of the guide baseline. */
  baseline: number;
  /** x-height the guides suggest (the natural size of the writing), px. */
  xHeight: number;
}

export interface Normalized {
  glyph: InkGlyph;
  /** Zone y taken as the baseline (always the guide's) and the scale (for tests and diagnostics). */
  baseline: number;
  scale: number;
}

/**
 * Strokes written in the zone (zone coordinates) → one InkGlyph: x from the ink's
 * left edge, y from the zone's baseline, everything scaled by X_HEIGHT / zone.xHeight.
 * Null for no ink.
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
  const baseline = zone.baseline;
  const scale = X_HEIGHT / zone.xHeight;
  const quantStep = chooseQuantStep(Math.max(1 / scale, PAGE_SCALE.max));
  const map = (p: InkPoint): InkPoint => ({ ...p, x: (p.x - minX) * scale, y: (p.y - baseline) * scale });
  const out: Stroke[] = strokes
    .filter((s) => s.points.length > 0)
    .map((s) => ({ ...s, width: Math.fround(s.width * scale), quantStep, points: s.points.map(map) }));
  return { glyph: { type: 'ink', strokes: out, width: (maxX - minX) * scale }, baseline, scale };
}
