// Splitting one pass of handwriting in the input zone into words (Р-5.4, step 3.3,
// author's decision of 23.11.2026: the space is an input object). Pure and
// deterministic, no ML. Two kinds of space:
//
//  - implicit — a horizontal GAP: the strokes of the pass are grouped by the x
//    intervals they cover; a stroke whose interval overlaps a group, or starts less
//    than WORD_GAP (x-heights) after its right edge, joins it. A dot over "i", a bar
//    of "т" or a correction written later lies in the x range of its letters, so it
//    stays in its word whatever the time order;
//  - explicit — a DASH below the baseline: a long, nearly horizontal stroke that lies
//    wholly under the zone's baseline. It is not ink and not drawn in the line; it
//    separates the words at its x centre even when there is no gap.
//
// The words come in x order (left to right), not in the order they were written;
// inside a word the strokes keep their writing order.

import type { Stroke } from '../ink/stroke';
import type { ZoneMetrics } from './inkNormalize';

/**
 * A gap between the x intervals of two groups of strokes that separates words, as a
 * share of the zone's x-height: gap >= WORD_GAP * xHeight splits, a smaller one does not.
 * 1.2 = 30 px at the guides: wider than the space between the letters of one word
 * (0.1–0.5 of the x-height; between two thin upright letters, "ll", about 1.1), narrower
 * than a space left on purpose. A false split inside a word cannot be undone by the
 * author in this step, a missed split can (the dash; splitting a word, step 3.4), so
 * the threshold errs on the large side. To be tuned on the iPad.
 */
export const WORD_GAP = 1.2;

/** A dash is at least this long (bbox width), as a share of the x-height: shorter strokes under the line are commas and tails. */
export const DASH_MIN_LENGTH = 1.0;
/** A dash is nearly horizontal: bbox height <= DASH_MAX_SLOPE * bbox width. */
export const DASH_MAX_SLOPE = 0.3;
/** A dash lies wholly below the baseline, at least this far from it (share of the x-height): the bottom bar of a letter written on the line is not a dash. */
export const DASH_BELOW = 0.2;

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boxOf(s: Stroke): Box | null {
  if (s.points.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

/** Is `s` (zone coordinates) a space dash: long enough, nearly horizontal, wholly below the baseline? */
export function isSpaceDash(s: Stroke, zone: ZoneMetrics): boolean {
  const b = boxOf(s);
  if (!b) return false;
  const w = b.maxX - b.minX;
  return w >= DASH_MIN_LENGTH * zone.xHeight && b.maxY - b.minY <= DASH_MAX_SLOPE * w && b.minY >= zone.baseline + DASH_BELOW * zone.xHeight;
}

/**
 * Words of a pass: the strokes (zone coordinates) without the dashes, grouped into
 * words, the words ordered by x. No ink (nothing, or only dashes) → no words.
 */
export function splitWords(strokes: readonly Stroke[], zone: ZoneMetrics): Stroke[][] {
  const cuts: number[] = []; // x centres of the dashes
  const ink: { s: Stroke; box: Box; at: number; cx: number }[] = [];
  strokes.forEach((s, at) => {
    const box = boxOf(s);
    if (!box) return;
    if (isSpaceDash(s, zone)) cuts.push((box.minX + box.maxX) / 2);
    else ink.push({ s, box, at, cx: (box.minX + box.maxX) / 2 });
  });

  // A dash puts every stroke whose centre is left of it apart from those right of it.
  const side = (cx: number) => cuts.reduce((n, c) => n + (cx > c ? 1 : 0), 0);
  const parts = new Map<number, typeof ink>();
  for (const it of ink) {
    const k = side(it.cx);
    parts.set(k, [...(parts.get(k) ?? []), it]);
  }

  const gap = WORD_GAP * zone.xHeight;
  const words: { minX: number; strokes: typeof ink }[] = [];
  for (const part of parts.values()) {
    // Group by x intervals, left to right: a stroke joins the group while it starts less than `gap` after the group's right edge.
    const sorted = part.slice().sort((a, b) => a.box.minX - b.box.minX || a.at - b.at);
    let cur: { minX: number; maxX: number; strokes: typeof ink } | null = null;
    for (const it of sorted) {
      if (cur && it.box.minX - cur.maxX < gap) {
        cur.maxX = Math.max(cur.maxX, it.box.maxX);
        cur.strokes.push(it);
      } else {
        if (cur) words.push(cur);
        cur = { minX: it.box.minX, maxX: it.box.maxX, strokes: [it] };
      }
    }
    if (cur) words.push(cur);
  }
  words.sort((a, b) => a.minX - b.minX);
  return words.map((w) => w.strokes.sort((a, b) => a.at - b.at).map((it) => it.s));
}
