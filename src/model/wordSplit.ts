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
//
// Step 3.4 adds the inverse use of the dash: splitGlyph cuts an already inserted word
// (an InkGlyph, glyph coordinates) at the x of the dashes into several words.

import type { InkPoint, Stroke } from '../ink/stroke';
import type { ZoneMetrics } from './inkNormalize';
import type { InkGlyph } from './textFlow';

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

// ---- Cutting an inserted word (step 3.4) ----------------------------------------

/**
 * A piece of a stroke cut by a line is dropped when its path is shorter than this many
 * stroke widths: it is a sliver of the pen cap that the other side's end covers anyway.
 * A stroke that is shorter than that as a whole (a dot, a short tick) is never cut: it
 * goes whole to the side its centre lies on.
 */
export const SLIVER_WIDTHS = 1;

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

/** The point of segment a→b on the vertical line x = `at`: every field of the point is interpolated. */
function crossing(a: InkPoint, b: InkPoint, at: number): InkPoint {
  const k = b.x === a.x ? 0 : (at - a.x) / (b.x - a.x);
  const p: InkPoint = { x: at, y: lerp(a.y, b.y, k), pressure: lerp(a.pressure, b.pressure, k), t: lerp(a.t, b.t, k) };
  if (a.tiltX !== undefined && b.tiltX !== undefined) p.tiltX = lerp(a.tiltX, b.tiltX, k);
  if (a.tiltY !== undefined && b.tiltY !== undefined) p.tiltY = lerp(a.tiltY, b.tiltY, k);
  return p;
}

const same = (a: InkPoint, b: InkPoint) => a.x === b.x && a.y === b.y;

function pathLength(pts: readonly InkPoint[]): number {
  let n = 0;
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  return n;
}

/**
 * Cuts one stroke by the vertical lines `cuts` (ascending); returns the pieces with
 * the band each lies in (band k is between cut k-1 and cut k; a point on a cut belongs
 * to the band on its right). A crossing adds the interpolated point on the line to
 * both pieces; a piece starts with it, so its time is rebased to 0.
 */
function cutStroke(s: Stroke, cuts: readonly number[]): { band: number; stroke: Stroke }[] {
  const bandOf = (x: number) => cuts.reduce((n, c) => n + (x >= c ? 1 : 0), 0);
  const pts = s.points;
  if (pts.length === 0) return [];
  const centre = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
  const whole = (band: number) => [{ band, stroke: s }];
  if (pathLength(pts) < SLIVER_WIDTHS * s.width) return whole(bandOf(centre));
  const pieces: { band: number; pts: InkPoint[] }[] = [{ band: bandOf(pts[0]!.x), pts: [pts[0]!] }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const from = bandOf(a.x);
    const to = bandOf(b.x);
    let cur = pieces[pieces.length - 1]!;
    if (from !== to) {
      // Cut lines passed by the segment, in the order of travel.
      const passed = from < to ? Array.from({ length: to - from }, (_, k) => from + k) : Array.from({ length: from - to }, (_, k) => from - 1 - k);
      for (const k of passed) {
        const at = crossing(a, b, cuts[k]!);
        if (!same(cur.pts[cur.pts.length - 1]!, at)) cur.pts.push(at);
        cur = { band: from < to ? k + 1 : k, pts: [at] };
        pieces.push(cur);
      }
    }
    if (!same(cur.pts[cur.pts.length - 1]!, b) || from === to) cur.pts.push(b);
  }
  if (pieces.length === 1) return whole(pieces[0]!.band);
  return pieces
    .filter((p) => pathLength(p.pts) >= SLIVER_WIDTHS * s.width)
    .map((p) => {
      const t0 = p.pts[0]!.t;
      return { band: p.band, stroke: { ...s, points: p.pts.map((q) => ({ ...q, t: q.t - t0 })) } };
    });
}

/**
 * Cuts an inserted word at vertical lines (`cuts`: x in GLYPH coordinates, any order)
 * into words. A stroke that crosses a line is cut geometrically (the point on the line
 * is interpolated); the parts go to the words on either side. Each part is normalized
 * like any word: x from the left edge of its ink, y and the scale untouched, so size and
 * level of every mark are kept; `width`, `quantStep` and the other stroke fields are the
 * source's. A band without ink makes no word, so a cut with no ink on one side does
 * nothing. Null when fewer than two words result (nothing to cut).
 */
export function splitGlyph(glyph: InkGlyph, cuts: readonly number[]): InkGlyph[] | null {
  const lines = [...new Set(cuts.filter(Number.isFinite))].sort((a, b) => a - b);
  if (lines.length === 0) return null;
  const bands: Stroke[][] = Array.from({ length: lines.length + 1 }, () => []);
  for (const s of glyph.strokes) for (const p of cutStroke(s, lines)) bands[p.band]!.push(p.stroke);
  const words: InkGlyph[] = [];
  for (const strokes of bands) {
    if (strokes.length === 0) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const s of strokes) {
      for (const p of s.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
      }
    }
    if (minX === Infinity) continue;
    words.push({ type: 'ink', width: maxX - minX, strokes: strokes.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p, x: p.x - minX })) })) });
  }
  return words.length >= 2 ? words : null;
}
