// Step 3.4: splitting an inserted word in two — the selected word as a sample in the zone,
// a dash under the baseline cuts it at its x (Р-5.4, author's decision of 27.11.2026; М-12).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InkPoint, Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { TextFocus } from '../src/app/textFocus';
import type { PenHost } from '../src/app/penTools';
import { readWbpage, writeWbpage } from '../src/format/wbpage';
import { appendWord, insertWords, splitWord } from '../src/model/edits';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { History, type Command } from '../src/model/history';
import { normalizeWord } from '../src/model/inkNormalize';
import { Page, type Block } from '../src/model/page';
import { LINE_HEIGHT, SPACE_WIDTH, X_HEIGHT, type InkGlyph } from '../src/model/textFlow';
import type { TextObject } from '../src/model/textObject';
import { SAMPLE_X, cutsFromDashes, sampleScale, sampleStrokes } from '../src/model/wordSample';
import { WORD_PAUSE_MS, WordPause } from '../src/model/wordPause';
import { SLIVER_WIDTHS, splitGlyph } from '../src/model/wordSplit';
import { ZONE_BASELINE, ZONE_H, ZONE_X_HEIGHT } from '../src/view/layout';
import { bar, word } from './helpers/handwriting';

const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };
const ZONE = { baseline: ZONE_BASELINE, xHeight: ZONE_X_HEIGHT };
const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });
/** Zone px per glyph unit of the sample at its natural size. */
const K = ZONE_X_HEIGHT / X_HEIGHT;

const w = (text: string, x0: number) => word(text, { h: ZONE_X_HEIGHT, base: ZONE_BASELINE, x0 });
/** A dash under the baseline (zone coordinates), 15 px below it, centred on zone x `cx`. */
const dashAt = (cx: number, len = 40) => bar(cx - len / 2, ZONE_BASELINE + 15, cx + len / 2, ZONE_BASELINE + 15);
/** The dash that cuts a sample (natural size, left margin SAMPLE_X) at glyph x `gx`. */
const dashAtGlyphX = (gx: number) => dashAt(SAMPLE_X + gx * K);

/** A handmade point. */
const P = (x: number, y: number, extra: Partial<InkPoint> = {}): InkPoint => ({ x, y, pressure: 0.5, t: 0, ...extra });
const S = (points: InkPoint[], width = 2): Stroke => ({ tool: 0, color: 0x1d1d1fff, width, quantStep: 1 / 128, points });
const G = (...strokes: Stroke[]): InkGlyph => {
  const xs = strokes.flatMap((s) => s.points.map((p) => p.x));
  return { type: 'ink', strokes, width: Math.max(...xs) - Math.min(...xs) };
};
/** A horizontal stroke from x0 to x1 at y, with a point every 10 units. */
const hline = (x0: number, x1: number, y = -5, width = 2): Stroke => {
  const pts: InkPoint[] = [];
  for (let x = x0; x < x1; x += 10) pts.push(P(x, y, { t: x - x0 }));
  pts.push(P(x1, y, { t: x1 - x0 }));
  return S(pts, width);
};
const xs = (s: Stroke) => s.points.map((p) => p.x);
const minX = (g: InkGlyph) => Math.min(...g.strokes.flatMap(xs));
const maxX = (g: InkGlyph) => Math.max(...g.strokes.flatMap(xs));

// ---------------------------------------------------------------------------------------

describe('splitGlyph: cutting a word at vertical lines (pure)', () => {
  it('strokes wholly left and wholly right of the cut go to their sides unchanged except for the x shift; the right part starts at 0', () => {
    const left = hline(0, 20, -5);
    const right = hline(40, 60, -8);
    const parts = splitGlyph(G(left, right), [30])!;
    expect(parts).toHaveLength(2);
    expect(parts[0]!.strokes).toEqual([left]); // nothing to shift: it starts at 0
    expect(parts[0]!.width).toBe(20);
    // x from the part's own left edge (40 → 0), y and everything else untouched.
    expect(parts[1]!.strokes).toHaveLength(1);
    expect(xs(parts[1]!.strokes[0]!)).toEqual(xs(right).map((x) => x - 40));
    expect(parts[1]!.strokes[0]!.points.map((p) => p.y)).toEqual(right.points.map((p) => p.y));
    expect(parts[1]!.width).toBe(20);
    expect(minX(parts[1]!)).toBe(0);
  });

  it('a stroke that crosses the cut is cut: the point on the line is interpolated (every field), both parts get it', () => {
    const s = S([P(0, -10, { pressure: 0.2, tiltX: 10, tiltY: -20, t: 0 }), P(100, -30, { pressure: 0.8, tiltX: 50, tiltY: 20, t: 100 })], 3);
    const parts = splitGlyph(G(s), [25])!;
    expect(parts).toHaveLength(2);
    const [l, r] = parts as [InkGlyph, InkGlyph];
    expect(l.strokes).toHaveLength(1);
    expect(r.strokes).toHaveLength(1);
    expect(l.strokes[0]!.points).toHaveLength(2);
    expect(r.strokes[0]!.points).toHaveLength(2);
    const at = l.strokes[0]!.points[1]!; // on the line, at 25 % of the segment
    expect(at.x).toBe(25);
    expect(at.y).toBeCloseTo(-15);
    expect(at.pressure).toBeCloseTo(0.35);
    expect(at.tiltX).toBeCloseTo(20);
    expect(at.tiltY).toBeCloseTo(-10);
    expect(at.t).toBeCloseTo(25);
    expect(l.width).toBe(25);
    // The right part: its first point is the same point, moved to x = 0 (left edge of its ink); y unchanged; time restarts at 0.
    const first = r.strokes[0]!.points[0]!;
    expect(first.x).toBe(0);
    expect(first.y).toBeCloseTo(-15);
    expect(first.pressure).toBeCloseTo(0.35);
    expect(first.t).toBe(0);
    expect(r.strokes[0]!.points[1]!.x).toBe(75);
    expect(r.strokes[0]!.points[1]!.t).toBeCloseTo(75);
    expect(r.width).toBe(75);
    // Width and quantStep are the source's.
    for (const g of parts) {
      expect(g.strokes[0]!.width).toBe(3);
      expect(g.strokes[0]!.quantStep).toBe(1 / 128);
      expect(g.strokes[0]!.color).toBe(s.color);
    }
  });

  it('tilt is left out of the interpolated point when the stroke has none', () => {
    const parts = splitGlyph(G(S([P(0, 0), P(100, 0)])), [50])!;
    expect('tiltX' in parts[0]!.strokes[0]!.points[1]!).toBe(false);
  });

  it('the parts keep the level and the size of the marks: y and the scale are not touched, only x moves', () => {
    const a = hline(0, 20, -17);
    const b = S([P(60, -34), P(60, 10)], 2); // an ascender and a descender at the right
    const parts = splitGlyph(G(a, b), [40])!;
    expect(parts[1]!.strokes[0]!.points.map((p) => p.y)).toEqual([-34, 10]);
    expect(parts[1]!.strokes[0]!.points.map((p) => p.x)).toEqual([0, 0]);
  });

  it('several cuts make several words; a stroke crossing two lines gives a piece in each band, in order', () => {
    const parts = splitGlyph(G(hline(0, 10), hline(20, 30), hline(60, 70), S([P(0, -20), P(70, -20)])), [15, 45])!;
    expect(parts).toHaveLength(3);
    expect(parts.map((g) => g.strokes.length)).toEqual([2, 2, 2]); // each band: its own stroke and a piece of the long one (left piece, bridge, right piece)
    expect(parts[0]!.width).toBe(15);
    expect(parts[1]!.width).toBe(30); // the bridge between the two lines: 15 → 45
    expect(parts[2]!.width).toBe(25); // from 45 to 70
    // The order of cuts given does not matter.
    expect(splitGlyph(G(hline(0, 10), hline(60, 70)), [45, 15])).toHaveLength(2);
  });

  it('a stroke that goes back across a line is cut at every crossing', () => {
    const zig = S([P(0, 0), P(40, 0), P(40, -10), P(0, -10)]); // right, up, left: crosses x = 20 twice
    const parts = splitGlyph(G(zig), [20])!;
    expect(parts[0]!.strokes).toHaveLength(2); // the start and the way back
    expect(parts[1]!.strokes).toHaveLength(1);
    expect(maxX(parts[0]!)).toBe(20);
    expect(parts[1]!.width).toBe(20);
  });

  it('a cut with no ink on one side does nothing: left of, right of and in a gap beyond the word', () => {
    const g = G(hline(10, 30), hline(50, 70));
    expect(splitGlyph(g, [5])).toBeNull(); // left of everything
    expect(splitGlyph(g, [90])).toBeNull(); // right of everything
    expect(splitGlyph(g, [5, 90])).toBeNull();
    expect(splitGlyph(g, [])).toBeNull();
    expect(splitGlyph(g, [Number.NaN])).toBeNull();
    // One good cut among useless ones: the useless ones change nothing.
    const parts = splitGlyph(g, [5, 40, 90])!;
    expect(parts).toHaveLength(2);
    expect(parts.map((p) => p.strokes.length)).toEqual([1, 1]);
    // Two cuts in one gap between the strokes give two words, not three: the band between them is empty.
    expect(splitGlyph(g, [38, 42])).toHaveLength(2);
  });

  it('a sliver at the cut is dropped: the piece shorter than the pen goes, the stroke stays whole on the other side', () => {
    // The last segment crosses the line 0.5 units before its end; the stroke is 2 wide.
    const s = S([P(0, 0), P(30, 0), P(50.5, 0)], 2);
    const tail = hline(60, 80);
    const parts = splitGlyph(G(s, tail), [50])!;
    expect(parts).toHaveLength(2);
    expect(parts[0]!.strokes).toHaveLength(1);
    expect(maxX(parts[0]!)).toBe(50); // it ends on the line (the interpolated point)
    expect(parts[1]!.strokes).toHaveLength(1); // the tail only: the 0.5-long sliver of s is gone
    expect(parts[1]!.strokes[0]!.points).toHaveLength(tail.points.length);
    expect(0.5).toBeLessThan(SLIVER_WIDTHS * 2);
    // The same stroke with a piece as long as the pen is kept (2 units of a 2-wide stroke).
    const kept = splitGlyph(G(S([P(0, 0), P(30, 0), P(52, 0)], 2), tail), [50])!;
    expect(kept[1]!.strokes).toHaveLength(2);
  });

  it('a dot or a short tick on the cut is not cut: it goes whole to the side of its centre', () => {
    const dotLeft = S([P(48, -20), P(51, -20)], 4); // centre 49.5, shorter than the pen is wide
    const dotRight = S([P(49, -20), P(52, -20)], 4); // centre 50.5
    const parts = splitGlyph(G(hline(0, 20), hline(80, 100), dotLeft, dotRight), [50])!;
    expect(parts[0]!.strokes).toHaveLength(2);
    expect(parts[1]!.strokes).toHaveLength(2);
    expect(parts[0]!.strokes.some((s) => s.points.length === 2 && s.width === 4)).toBe(true);
    expect(parts[1]!.strokes.some((s) => s.points.length === 2 && s.width === 4)).toBe(true);
  });

  it('a stroke exactly on the line (a vertical bar) lies right of it, whole', () => {
    const parts = splitGlyph(G(hline(0, 20), S([P(50, -30), P(50, 0)])), [50])!;
    expect(parts[0]!.strokes).toHaveLength(1);
    expect(parts[1]!.strokes).toHaveLength(1);
    expect(parts[1]!.strokes[0]!.points.map((p) => p.x)).toEqual([0, 0]);
  });

  it('does not change the source word', () => {
    const g = G(hline(0, 100));
    const snapshot = JSON.stringify(g);
    splitGlyph(g, [50]);
    expect(JSON.stringify(g)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------------------

describe('the sample of a word in the zone (pure)', () => {
  const written = () => normalizeWord(w('dolly', 40), ZONE)!.glyph;

  it('is the inverse of normalizeWord: normalizing the sample gives the word back', () => {
    const g = written();
    const back = normalizeWord(sampleStrokes(g, ZONE, 1000), ZONE)!;
    expect(back.glyph.width).toBeCloseTo(g.width, 9);
    expect(back.glyph.strokes).toHaveLength(g.strokes.length);
    g.strokes.forEach((s, i) => {
      const t = back.glyph.strokes[i]!;
      expect(t.width).toBeCloseTo(s.width, 5);
      s.points.forEach((p, j) => {
        expect(t.points[j]!.x).toBeCloseTo(p.x, 9);
        expect(t.points[j]!.y).toBeCloseTo(p.y, 9);
        expect(t.points[j]!.pressure).toBe(p.pressure);
      });
    });
  });

  it('puts the baseline of the word on the zone guide and its left edge at the margin; the scale is the zone x-height over the line x-height', () => {
    const g = written();
    const s = sampleStrokes(g, ZONE, 1000);
    expect(Math.min(...s.flatMap(xs))).toBeCloseTo(SAMPLE_X, 9);
    expect(sampleScale(g, ZONE, 1000)).toBeCloseTo(K, 12);
    // A point of the word at y = 0 (on its baseline) lies on the guide.
    const onBase = g.strokes.flatMap((st, i) => st.points.map((p, j) => ({ p, q: s[i]!.points[j]! }))).find(({ p }) => p.y === 0);
    expect(onBase).toBeDefined();
    expect(onBase!.q.y).toBe(ZONE_BASELINE);
    // A mark one line x-height above the baseline goes one zone x-height above the guide.
    const t = sampleStrokes(G(S([P(0, -X_HEIGHT), P(5, 0)])), ZONE, 1000);
    expect(t[0]!.points[0]!.y).toBeCloseTo(ZONE_BASELINE - ZONE_X_HEIGHT, 9);
  });

  it('a word wider than the zone is shrunk to fit between the margins, both ways; the round trip still holds with the scale', () => {
    const g = G(hline(0, 900), S([P(10, -34), P(10, 0)]));
    expect(sampleScale(g, ZONE, 400)).toBeCloseTo((400 - 2 * SAMPLE_X) / 900, 12);
    const s = sampleStrokes(g, ZONE, 400);
    expect(Math.max(...s.flatMap(xs))).toBeCloseTo(400 - SAMPLE_X, 9);
    expect(s[1]!.points[0]!.y).toBeCloseTo(ZONE_BASELINE - 34 * sampleScale(g, ZONE, 400), 9);
    // A dash at the sample's right end maps back to the glyph's right end.
    expect(cutsFromDashes([dashAt(400 - SAMPLE_X, 20)], g, ZONE, 400)[0]).toBeCloseTo(900, 6);
    // A word that fits is not shrunk.
    expect(sampleScale(G(hline(0, 100)), ZONE, 400)).toBeCloseTo(K, 12);
  });

  it('cutsFromDashes: the centre of each dash in the glyph coordinates (the inverse of where the sample draws that x)', () => {
    const g = written();
    const s = sampleStrokes(g, ZONE, 1000);
    const cuts = cutsFromDashes([dashAtGlyphX(30), dashAtGlyphX(55.5)], g, ZONE, 1000);
    expect(cuts[0]).toBeCloseTo(30, 9);
    expect(cuts[1]).toBeCloseTo(55.5, 9);
    // The same through the drawn sample: a dash centred on x of a sample point cuts at that point's glyph x.
    const p = s[2]!.points[3]!;
    expect(cutsFromDashes([dashAt(p.x)], g, ZONE, 1000)[0]).toBeCloseTo(g.strokes[2]!.points[3]!.x, 9);
  });
});

// ---------------------------------------------------------------------------------------

function setup() {
  let t = 1000;
  let n = 0;
  return new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => (t += 1), () => `id${n++}`);
}

/** A handmade stored word. */
const stored = (tag: number, width = 100): InkGlyph => G(S([P(0, -tag), P(width, 0, { t: 8 })]));

/** The word "onon" as the zone normalizes it: four strokes, the 3rd letter starts at glyph x ≈ 55·0.68. */
const onon = () => normalizeWord(w('onon', 20), ZONE)!.glyph;

describe('splitting the selected word in the text focus', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(items: InkGlyph[] = [stored(1, 60), onon(), stored(3, 60)], mkPause?: (onWord: (s: Stroke[]) => void) => WordPause) {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: 0 })!;
    items.forEach((g) => appendWord(page, t, g));
    const log: { cmd: Command; scope?: Block }[] = [];
    const toasts: string[] = [];
    const history = new History();
    const host: PenHost = {
      page,
      pageCam: { x: 0, y: 0, scale: 1 },
      ceilingText: 'C',
      record: (cmd, scope) => {
        if (!cmd) return;
        log.push({ cmd, scope });
        history.push(cmd);
      },
      changed: () => {},
      drawFinished: () => {},
      redrawMain: () => {},
      toast: (m) => void toasts.push(m),
    };
    const tf = new TextFocus(host, () => zone, () => {}, () => {}, mkPause);
    tf.enter(t);
    return { page, t, tf, log, toasts, history, old: t.items.slice() };
  }

  function write(tf: TextFocus, strokes: readonly Stroke[]): void {
    for (const s of strokes) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      expect(g).not.toBeNull();
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  /** Pen tap on the middle of word `i` of the block (block coordinates = screen coordinates here). */
  function select(t: TextObject, tf: TextFocus, i: number): void {
    const b = t.widthsOf();
    const p = t.layout.placed[i]!;
    const g = tf.down([pt(p.x + b[i]! / 2, p.line * LINE_HEIGHT + 10)])!;
    g.up();
  }

  /** Glyph x where the strokes of `g` of letter `k` (0-based) of "onon" start / end, to put dashes in the gaps. */
  const gapAfterLetter = (g: InkGlyph, k: number) => {
    const a = Math.max(...g.strokes[k]!.points.map((p) => p.x));
    const b = Math.min(...g.strokes[k + 1]!.points.map((p) => p.x));
    return (a + b) / 2;
  };

  it('shows the selected handwritten word in the zone: pale sample at the margin, not part of the pass, gone with the selection', () => {
    const { t, tf, history } = make();
    expect(tf.sample).toEqual([]); // nothing selected
    select(t, tf, 1);
    expect(tf.selectedIndex).toBe(1);
    const g = t.items[1] as InkGlyph;
    expect(tf.sample).toEqual(sampleStrokes(g, ZONE, zone.w));
    expect(tf.sample.length).toBe(4);
    expect(tf.pending).toEqual([]); // not a stroke of the pass
    expect(Math.min(...tf.sample.flatMap(xs))).toBeCloseTo(SAMPLE_X, 9);
    // A stroke written over it joins the pass, the sample does not.
    write(tf, [bar(300, 120, 340, 120)]);
    expect(tf.pending).toHaveLength(1);
    expect(tf.sample).toHaveLength(4);
    vi.advanceTimersByTime(WORD_PAUSE_MS); // replaces the word with exactly the ink written, no trace of the sample
    expect(t.items).toHaveLength(3);
    const rep = t.items[1] as InkGlyph;
    expect(rep.strokes).toHaveLength(1);
    expect(tf.sample).toEqual([]);
    // Undo: the selection (and the sample) goes.
    tf.afterHistory(history.undo(), false);
    expect(tf.selectedIndex).toBeNull();
    expect(tf.sample).toEqual([]);
  });

  it('the sample goes at once on unselect (tap on the selected word), on a tap in a gap, on exit and on undo/redo of a split; a typed word has none', () => {
    const { t, tf, history } = make();
    select(t, tf, 1);
    expect(tf.sample.length).toBeGreaterThan(0);
    select(t, tf, 1); // tap the selected word: unselect
    expect(tf.sample).toEqual([]);
    select(t, tf, 1);
    tf.down([pt(450, 10)])!.up(); // right of the last word of the line: the gap at its end
    expect(tf.selectedIndex).toBeNull();
    expect(tf.sample).toEqual([]);

    select(t, tf, 1);
    const g = t.items[1] as InkGlyph;
    write(tf, [dashAtGlyphX(gapAfterLetter(g, 1))]);
    expect(t.items).toHaveLength(4);
    expect(tf.sample).toEqual([]); // the split took the selection
    tf.afterHistory(history.undo(), false);
    expect(tf.sample).toEqual([]);
    tf.afterHistory(history.redo(), true);
    expect(tf.sample).toEqual([]);

    select(t, tf, 1);
    expect(tf.sample.length).toBeGreaterThan(0);
    tf.exit();
    expect(tf.sample).toEqual([]);

    // A typed word: selected, but no sample and no cut.
    const typed = make([stored(1, 60), stored(2, 60)]);
    typed.t.setItems([typed.t.items[0]!, { type: 'text', text: 'слово' }]);
    select(typed.t, typed.tf, 1);
    expect(typed.tf.selectedIndex).toBe(1);
    expect(typed.tf.sample).toEqual([]);
  });

  it('a dash between two letters cuts the word in two: the parts in place of the word in order, a plain space between, the cursor after the first part, one history step', () => {
    const { t, tf, log, history, old, toasts } = make();
    const g = onon();
    select(t, tf, 1);
    write(tf, [dashAtGlyphX(gapAfterLetter(g, 1))]); // between "on" and "on"; no pause needed: the dash ends the pass
    expect(toasts).toEqual([]);
    expect(t.items).toHaveLength(4);
    expect(t.items[0]).toBe(old[0]);
    expect(t.items[3]).toBe(old[2]);
    const [a, b] = [t.items[1] as InkGlyph, t.items[2] as InkGlyph];
    expect(a.strokes).toHaveLength(2);
    expect(b.strokes).toHaveLength(2);
    // Each part starts at its own left edge, nothing else moved: y and the sizes are the word's.
    expect(minX(a)).toBe(0);
    expect(minX(b)).toBe(0);
    expect(a.width).toBeCloseTo(Math.max(...g.strokes[1]!.points.map((p) => p.x)), 9);
    expect(b.width).toBeCloseTo(g.width - Math.min(...g.strokes[2]!.points.map((p) => p.x)), 9);
    const shift = Math.min(...g.strokes[2]!.points.map((p) => p.x));
    expect(b.strokes[1]!.points.map((p) => p.y)).toEqual(g.strokes[3]!.points.map((p) => p.y));
    expect(b.strokes[1]!.points.map((p) => p.x + shift)).toEqual(g.strokes[3]!.points.map((p) => p.x).map((x) => expect.closeTo(x, 9)));
    // Between the parts the usual space.
    const placed = t.layout.placed;
    expect(placed[2]!.x - (placed[1]!.x + a.width)).toBeCloseTo(SPACE_WIDTH, 9);
    // The cursor is after the first part, nothing is selected.
    expect(tf.cursorIndex).toBe(2);
    expect(tf.selectedIndex).toBeNull();
    // ONE history step.
    expect(log).toHaveLength(1);
    expect(history.sizes).toEqual({ undo: 1, redo: 0 });
    expect(log[0]!.scope).toBe(t);

    // Undo gives the very same word back (the selection is not restored, as for every undo in 3.2); the cursor after it.
    const split = t.items.slice();
    tf.afterHistory(history.undo(), false);
    expect(t.items).toEqual(old);
    expect(t.items.every((it, i) => it === old[i])).toBe(true);
    expect(tf.cursorIndex).toBe(2);
    expect(tf.selectedIndex).toBeNull();
    expect(history.canUndo).toBe(false);
    // Redo cuts it the same way: the very same parts, cursor after the first.
    tf.afterHistory(history.redo(), true);
    expect(t.items.every((it, i) => it === split[i])).toBe(true);
    expect(tf.cursorIndex).toBe(2);
  });

  it('a dash across a letter cuts its stroke: the left half stays in the first word, the right half goes to the second', () => {
    const { t, tf } = make([onon()]);
    const g = onon();
    select(t, tf, 0);
    const o = g.strokes[2]!; // the second "o": closed curve, crossed twice by a vertical line through its middle
    const mid = (Math.min(...o.points.map((p) => p.x)) + Math.max(...o.points.map((p) => p.x))) / 2;
    const cut = mid + 0.3; // not through a vertex of the curve
    write(tf, [dashAtGlyphX(cut)]);
    expect(t.items).toHaveLength(2);
    const [a, b] = t.items as [InkGlyph, InkGlyph];
    expect(a.strokes).toHaveLength(3); // o, n, the left part of the second o
    expect(b.strokes).toHaveLength(3); // the right part of the second o in two pieces (the curve starts on the right), and the last n
    expect(maxX(a)).toBeCloseTo(cut, 9);
    expect(minX(b)).toBe(0);
    expect(b.width).toBeCloseTo(g.width - cut, 9);
    // The total length of ink is not lost: every point of the source is in a part (cut ones add two points on the line).
    const pts = (gl: InkGlyph) => gl.strokes.reduce((n, s) => n + s.points.length, 0);
    expect(pts(a) + pts(b)).toBe(pts(g) + 4);
  });

  it('a word cut twice in one pass: three words, one history step; the cursor after the first', () => {
    const { t, tf, log } = make([onon()], (onWord) => new WordPause(onWord)); // the dash does not end the pass here
    const g = onon();
    select(t, tf, 0);
    write(tf, [dashAtGlyphX(gapAfterLetter(g, 0)), dashAtGlyphX(gapAfterLetter(g, 2))]);
    expect(t.items).toHaveLength(1); // wait for the pause
    expect(tf.pending).toHaveLength(2);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items.map((it) => (it as InkGlyph).strokes.length)).toEqual([1, 2, 1]);
    expect(log).toHaveLength(1);
    expect(tf.cursorIndex).toBe(1);
  });

  it('a dash that misses the ink on one side changes nothing: a toast, the word stays selected, no history step, the zone is empty', () => {
    const { t, tf, log, toasts, history, old } = make();
    select(t, tf, 1);
    const hash = t.contentHash;
    write(tf, [dashAt(18, 30)]); // left of the word's ink (glyph x < 0)
    write(tf, [dashAt(900)]); // right of it
    expect(toasts).toHaveLength(2);
    expect(t.items).toEqual(old);
    expect(t.contentHash).toBe(hash);
    expect(log).toHaveLength(0);
    expect(history.canUndo).toBe(false);
    expect(tf.selectedIndex).toBe(1);
    expect(tf.pending).toEqual([]);
    expect(tf.sample.length).toBeGreaterThan(0);
  });

  it('only dashes cut; a pass with ink and a dash replaces the word as before (the sample does not take part in how the phrase splits)', () => {
    const { t, tf, old, log } = make();
    select(t, tf, 1);
    write(tf, w('o', 300)); // ink: goes to the pass, no pause yet
    write(tf, [dashAt(SAMPLE_X + 40)]); // the dash ends the pass: ink + dash → the usual replace (one word: the dash is at the left of the ink)
    expect(t.items).toHaveLength(3);
    expect(t.items[1]).not.toBe(old[1]);
    expect((t.items[1] as InkGlyph).strokes).toHaveLength(1);
    expect(log).toHaveLength(1);

    // Ink on both sides of the dash: the phrase is two words, still the replacement (a split of the SAMPLE would be 2 too, but of 4 strokes).
    const b = make();
    select(b.t, b.tf, 1);
    write(b.tf, [...w('o', 300), ...w('o', 500)]);
    write(b.tf, [dashAt(450)]);
    expect(b.t.items).toHaveLength(4);
    expect((b.t.items[1] as InkGlyph).strokes).toHaveLength(1);
    expect((b.t.items[2] as InkGlyph).strokes).toHaveLength(1);
  });

  it('a typed word is not cut: a dash with it selected does nothing and says nothing', () => {
    const { t, tf, log, toasts } = make([stored(1, 60), stored(2, 60)]);
    t.setItems([t.items[0]!, { type: 'text', text: 'слово' }]);
    select(t, tf, 1);
    expect(tf.selectedIndex).toBe(1);
    write(tf, [dashAt(200)]);
    expect(t.items).toHaveLength(2);
    expect(log).toHaveLength(0);
    expect(toasts).toEqual([]);
    expect(tf.selectedIndex).toBe(1);
  });

  it('without a selection a dash only separates the words of its own pass, as in 3.3', () => {
    const { t, tf, toasts } = make([]);
    write(tf, [...w('ono', 20), dashAt(300)]);
    expect(t.items).toHaveLength(1);
    expect(toasts).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------

describe('splitWord: the pure edit', () => {
  it('replaces one handwritten word by its parts as ONE FlowEdit; hints for the cursor; refuses what it should', () => {
    const page = setup();
    const t = page.addText({ x: 0, y: 0 })!;
    [stored(1, 60), G(hline(0, 100)), stored(3, 60)].forEach((g) => appendWord(page, t, g));
    const old = t.items.slice();
    const parts = splitGlyph(old[1] as InkGlyph, [50])!;
    const e = splitWord(page, t, 1, parts)!;
    expect(t.items).toHaveLength(4);
    expect([e.cursorUndo, e.cursorRedo]).toEqual([2, 2]);
    expect(e.target).toBe(t.id);
    e.undo();
    expect(t.items).toEqual(old);
    e.redo();
    expect(t.items[1]).toBe(parts[0]);
    expect(t.items[2]).toBe(parts[1]);
    e.undo();
    expect(splitWord(page, t, 1, [parts[0]!])).toBeNull(); // fewer than two
    expect(splitWord(page, t, 1, [])).toBeNull();
    expect(splitWord(page, t, 3, parts)).toBeNull();
    expect(splitWord(page, t, -1, parts)).toBeNull();
    expect(splitWord(page, t, 0.5, parts)).toBeNull();
    t.setItems([old[0]!, { type: 'text', text: 'ab' }, old[2]!]);
    expect(splitWord(page, t, 1, parts)).toBeNull(); // a typed word
  });
});

describe('the page ceiling for a split', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A 160 wide block in the bottom line of the page: a 140-wide word fits in it, two halves with a space would wrap. */
  function make() {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!;
    const toasts: string[] = [];
    const log: Command[] = [];
    const host: PenHost = {
      page,
      pageCam: { x: 0, y: -t.bounds.y, scale: 1 },
      ceilingText: 'C',
      record: (cmd) => void (cmd && log.push(cmd)),
      changed: () => {},
      drawFinished: () => {},
      redrawMain: () => {},
      toast: (m) => void toasts.push(m),
    };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    return { page, t, tf, toasts, log };
  }

  it('a split that makes the block grow past the ceiling changes nothing: a toast, the word stays selected; a narrow word splits fine', () => {
    const { page, t, tf, toasts, log } = make();
    appendWord(page, t, G(hline(0, 140)));
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    tf.down([pt(60, 10)])!.up();
    expect(tf.selectedIndex).toBe(0);
    const hash = t.contentHash;
    const gx = (g: number) => dashAtGlyphX(g);
    for (const s of [gx(70)]) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
    expect(t.items).toHaveLength(1);
    expect(t.contentHash).toBe(hash);
    expect(log).toHaveLength(0);
    expect(toasts).toEqual(['Слово не разбито: страница не больше C']);
    expect(tf.selectedIndex).toBe(0);
    // The pure edit refuses it too, and a split into short parts (two 20-wide halves fit one line) is fine.
    const halves = splitGlyph(t.items[0] as InkGlyph, [70])!;
    expect(splitWord(page, t, 0, halves)).toBeNull();
    const small = splitGlyph(G(hline(0, 40)), [20])!;
    expect(splitWord(page, t, 0, small)).not.toBeNull();
    expect(t.bounds.h).toBe(LINE_HEIGHT);
  });
});

// ---------------------------------------------------------------------------------------

describe('saving a split word', () => {
  it('a page with a split word writes to .wbpage and opens to the same words; export → import → export is byte for byte', async () => {
    const page = setup();
    const t = page.addText({ x: 0, y: 0 })!;
    [stored(1, 60), onon(), stored(3, 60)].forEach((g) => appendWord(page, t, g));
    const parts = splitGlyph(t.items[1] as InkGlyph, [onon().strokes[1]!.points.reduce((m, p) => Math.max(m, p.x), 0) + 2])!;
    const h = new History();
    h.push(splitWord(page, t, 1, parts)!);
    expect(t.items).toHaveLength(4);

    const first = writeWbpage(page.toStored());
    const errors: string[] = [];
    const back = Page.fromStored(await readWbpage(first), errors);
    expect(errors).toEqual([]);
    const bt = back.find(t.id) as TextObject;
    expect(bt.items).toHaveLength(4);
    expect(bt.contentHash).toBe(t.contentHash);
    expect(bt.bounds).toEqual(t.bounds);
    t.items.forEach((it, i) => {
      const b = bt.items[i] as InkGlyph;
      const a = it as InkGlyph;
      expect(b.strokes).toHaveLength(a.strokes.length);
      expect(b.width).toBeCloseTo(a.width, 6);
      a.strokes.forEach((s, j) => expect(b.strokes[j]!.points).toHaveLength(s.points.length));
    });
    expect(bt.widthsOf()).toEqual(t.widthsOf());
    expect(writeWbpage(back.toStored())).toEqual(first);

    // After undo the saved page holds the whole word again.
    h.undo();
    const again = Page.fromStored(await readWbpage(writeWbpage(page.toStored())), []);
    expect((again.find(t.id) as TextObject).items).toHaveLength(3);
  });
});

describe('other edits are untouched by the split code', () => {
  it('insertWords still works with the same hints', () => {
    const page = setup();
    const t = page.addText({ x: 0, y: 0 })!;
    appendWord(page, t, stored(1, 20));
    const e = insertWords(page, t, 0, [stored(2, 20), stored(3, 20)])!;
    expect([e.cursorUndo, e.cursorRedo]).toEqual([0, 2]);
  });
});
