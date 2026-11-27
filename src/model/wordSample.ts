// The sample of a selected word in the input zone (Р-5.4, author's decision of
// 27.11.2026, step 3.4): the word's ink is shown large "as written" — the inverse of
// normalizeWord — so a dash under the baseline can mark where to cut it. Pure.
//
// Zone coordinates, like the strokes written in the zone: the baseline of the word is
// the zone's guide, the scale is zone.xHeight / X_HEIGHT (zone px per glyph unit), x
// starts at SAMPLE_X. A word wider than the zone (minus the margins) is shrunk to fit,
// both ways (x and y), so that all of it is visible and every point of it can be cut.
// The sample is never part of the pass being written and is not saved.

import type { Stroke } from '../ink/stroke';
import type { ZoneMetrics } from './inkNormalize';
import { X_HEIGHT, type InkGlyph } from './textFlow';

/** Left margin of the sample in the zone, zone px. */
export const SAMPLE_X = 24;

/** Zone px per glyph unit for `glyph` in a zone `zoneW` px wide: natural size, or smaller if the word does not fit. */
export function sampleScale(glyph: InkGlyph, zone: ZoneMetrics, zoneW: number): number {
  const natural = zone.xHeight / X_HEIGHT;
  const room = Math.max(1, zoneW - 2 * SAMPLE_X);
  return glyph.width * natural > room ? room / glyph.width : natural;
}

/** The ink of the word in zone coordinates (new strokes; the word is untouched). */
export function sampleStrokes(glyph: InkGlyph, zone: ZoneMetrics, zoneW: number): Stroke[] {
  const k = sampleScale(glyph, zone, zoneW);
  return glyph.strokes.map((s) => ({
    ...s,
    width: s.width * k,
    points: s.points.map((p) => ({ ...p, x: SAMPLE_X + p.x * k, y: zone.baseline + p.y * k })),
  }));
}

/** x of the cut line of every dash, in GLYPH coordinates: the dash's centre (zone coordinates) → the word's. */
export function cutsFromDashes(dashes: readonly Stroke[], glyph: InkGlyph, zone: ZoneMetrics, zoneW: number): number[] {
  const k = sampleScale(glyph, zone, zoneW);
  const cuts: number[] = [];
  for (const d of dashes) {
    if (d.points.length === 0) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of d.points) {
      if (p.x < lo) lo = p.x;
      if (p.x > hi) hi = p.x;
    }
    cuts.push(((lo + hi) / 2 - SAMPLE_X) / k);
  }
  return cuts;
}
