// Step 3.1 / author's decision of 23.11.2026: normalization of a handwritten word
// (Р-5.4, М-12) — one scale and one baseline for every word, "as written" — the word
// pause and the flow layout (М-11).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import { normalizeWord, type ZoneMetrics } from '../src/model/inkNormalize';
import { LINE_HEIGHT, SPACE_WIDTH, TEXT_PAD_X, X_HEIGHT, heightForLines, layoutFlow } from '../src/model/textFlow';
import { WORD_PAUSE_MS, WordPause } from '../src/model/wordPause';
import { ZONE_BASELINE, ZONE_X_HEIGHT } from '../src/view/layout';
import { word } from './helpers/handwriting';

const ZONE: ZoneMetrics = { baseline: 140, xHeight: 25 };
const SCALE = X_HEIGHT / ZONE.xHeight;

/** y extent of the normalized glyph (glyph coordinates: baseline 0, up negative). */
function yRange(strokes: readonly Stroke[]): [number, number] {
  const ys = strokes.flatMap((s) => s.points.map((p) => p.y));
  return [Math.min(...ys), Math.max(...ys)];
}

/** Written at the x-height `h` on the baseline `base` (zone y), from x0. */
const write = (text: string, h = ZONE.xHeight, base = ZONE.baseline, x0 = 20) => word(text, { h, base, x0 });

describe('normalization: one scale, one baseline, as written (Р-5.4)', () => {
  it('the zone constants: guides at the natural writing size, room for descenders below the baseline', () => {
    expect(ZONE_X_HEIGHT).toBe(25);
    expect(ZONE_BASELINE).toBe(140);
    expect(ZONE).toEqual({ baseline: ZONE_BASELINE, xHeight: ZONE_X_HEIGHT });
  });

  it("the scale is X_HEIGHT / zone x-height for every word, the baseline is the zone's", () => {
    for (const w of ['o', 'n', 'ono', 'dolly', 'pypy', '.', ',', '-']) {
      const n = normalizeWord(write(w), ZONE)!;
      expect(n.scale).toBe(SCALE);
      expect(n.baseline).toBe(ZONE.baseline);
    }
  });

  it('the same strokes shifted along x give the same word: x counts from the left edge of the ink', () => {
    const a = normalizeWord(write('dolly', 25, 140, 10), ZONE)!;
    const b = normalizeWord(write('dolly', 25, 140, 333), ZONE)!;
    expect(b.glyph.width).toBeCloseTo(a.glyph.width, 9);
    b.glyph.strokes.forEach((s, i) =>
      s.points.forEach((p, k) => {
        expect(p.x).toBeCloseTo(a.glyph.strokes[i]!.points[k]!.x, 9);
        expect(p.y).toBe(a.glyph.strokes[i]!.points[k]!.y);
      }),
    );
    const xs = b.glyph.strokes.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBeCloseTo(b.glyph.width, 9);
  });

  it('a shift along y against the guides is kept, in proportion to the scale ("as written")', () => {
    const [t0, b0] = yRange(normalizeWord(write('ono', 25, 140), ZONE)!.glyph.strokes);
    const [t1, b1] = yRange(normalizeWord(write('ono', 25, 125), ZONE)!.glyph.strokes); // written 15 px higher
    expect(t1 - t0).toBeCloseTo(-15 * SCALE, 6);
    expect(b1 - b0).toBeCloseTo(-15 * SCALE, 6);
    expect(b0).toBeCloseTo(0, 6); // on the guide: on the line
    expect(b1).toBeLessThan(-5); // floating above the line
  });

  it('every point is mapped as y = (written - baseline) x scale, x = (written - left) x scale', () => {
    const src = write('dolly', 30, 150, 77);
    const n = normalizeWord(src, ZONE)!;
    const left = Math.min(...src.flatMap((s) => s.points.map((p) => p.x)));
    n.glyph.strokes.forEach((s, i) =>
      s.points.forEach((p, k) => {
        const o = src[i]!.points[k]!;
        expect(p.y).toBeCloseTo((o.y - ZONE.baseline) * SCALE, 9);
        expect(p.x).toBeCloseTo((o.x - left) * SCALE, 9);
      }),
    );
  });

  it('single letters written at the same size come out the same height, whatever their shape (no per-word scale)', () => {
    for (const w of ['o', 'n', 'ono']) {
      const [top, bottom] = yRange(normalizeWord(write(w, 22), ZONE)!.glyph.strokes);
      expect(top).toBeCloseTo(-22 * SCALE, 6);
      expect(bottom).toBeCloseTo(0, 6);
    }
    // 20…29 px (what the author's letters measured): the size follows what was written, linearly — no 3× spread.
    const written = [20, 22, 25, 29];
    const sizes = written.map((h) => -yRange(normalizeWord(write('o', h), ZONE)!.glyph.strokes)[0]);
    sizes.forEach((v, i) => expect(v).toBeCloseTo(written[i]! * SCALE, 6));
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeCloseTo(29 / 20, 6);
  });

  it('ascenders and descenders keep their written length; the scale is not taken from the body of the word', () => {
    expect(yRange(normalizeWord(write('dolly'), ZONE)!.glyph.strokes)[0]).toBeCloseTo(-2 * 25 * SCALE, 6); // ascender: twice the body
    expect(yRange(normalizeWord(write('pypy'), ZONE)!.glyph.strokes)[1]).toBeCloseTo(0.8 * 25 * SCALE, 6);
  });

  it('a dot and a comma stand where they were written relative to the baseline', () => {
    const [dTop, dBottom] = yRange(normalizeWord(write('.'), ZONE)!.glyph.strokes);
    expect(dBottom).toBeCloseTo(0, 6); // on the line
    expect(dBottom - dTop).toBeLessThan(0.2 * X_HEIGHT);
    expect(yRange(normalizeWord(write(','), ZONE)!.glyph.strokes)[1]).toBeCloseTo(0.35 * 25 * SCALE, 6); // hangs below the line
    // A dot written higher is higher, not snapped to the line.
    expect(yRange(normalizeWord(write('.', 25, 120), ZONE)!.glyph.strokes)[1]).toBeCloseTo(-20 * SCALE, 6);
  });

  it('width is the scaled ink width; strokes keep style, line width scales, quantStep is a power of two', () => {
    const src = write('ono', 25, 140, 333);
    const n = normalizeWord(src, ZONE)!;
    const srcXs = src.flatMap((s) => s.points.map((p) => p.x));
    expect(n.glyph.width).toBeCloseTo((Math.max(...srcXs) - Math.min(...srcXs)) * SCALE, 9);
    const s0 = n.glyph.strokes[0]!;
    expect(s0.color).toBe(src[0]!.color);
    expect(s0.width).toBe(Math.fround(src[0]!.width * SCALE));
    expect(Number.isInteger(Math.log2(s0.quantStep))).toBe(true);
    expect(s0.points[0]!.t).toBe(src[0]!.points[0]!.t);
  });

  it('deterministic: the same strokes give the same glyph', () => {
    expect(normalizeWord(write('dolly'), ZONE)).toEqual(normalizeWord(write('dolly'), ZONE));
  });

  it('no ink → null', () => {
    expect(normalizeWord([], ZONE)).toBeNull();
  });
});

describe('word pause (Р-5.4: 700 ms)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const s = word('o');

  it('a touch before the pause ends continues the same word; the word comes 700 ms after the last pen-up', () => {
    const words: Stroke[][] = [];
    const p = new WordPause((w) => words.push(w));
    p.penDown();
    p.penUp(s[0]!);
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(words).toHaveLength(0);
    p.penDown(); // 699 ms: the word continues
    vi.advanceTimersByTime(5000); // pen held down: no word
    expect(words).toHaveLength(0);
    p.penUp(s[0]!);
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(words).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(words).toHaveLength(1);
    expect(words[0]).toHaveLength(2);
    expect(p.strokes).toHaveLength(0);
  });

  it('after the pause a new stroke starts a new word', () => {
    const words: Stroke[][] = [];
    const p = new WordPause((w) => words.push(w));
    p.penDown();
    p.penUp(s[0]!);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    p.penDown();
    p.penUp(s[0]!);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(words.map((w) => w.length)).toEqual([1, 1]);
  });

  it('flush ends the word now; discard drops it; a pen-up without a stroke starts no word', () => {
    const words: Stroke[][] = [];
    const p = new WordPause((w) => words.push(w));
    p.penDown();
    p.penUp(null);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(words).toHaveLength(0);
    p.penUp(s[0]!);
    p.flush();
    expect(words).toHaveLength(1);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(words).toHaveLength(1); // the timer was cancelled
    p.penUp(s[0]!);
    p.discard();
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(words).toHaveLength(1);
    expect(p.pending).toBe(false);
  });
});

describe('flow layout: wrap only between words (М-11, author decisions)', () => {
  const W = 200; // content from TEXT_PAD_X to W − TEXT_PAD_X = 184

  it('words left to right with a space; a word that does not fit goes to the next line', () => {
    const l = layoutFlow([60, 60, 60], W);
    expect(l.placed).toEqual([
      { x: TEXT_PAD_X, line: 0 },
      { x: TEXT_PAD_X + 60 + SPACE_WIDTH, line: 0 },
      { x: TEXT_PAD_X, line: 1 }, // 8 + 60 + 14 + 60 + 14 + 60 = 216 > 192
    ]);
    expect(l.lines).toBe(2);
  });

  it('a word exactly up to the right padding still fits', () => {
    const w2 = W - 2 * TEXT_PAD_X - 50 - SPACE_WIDTH;
    expect(layoutFlow([50, w2], W).lines).toBe(1);
    expect(layoutFlow([50, w2 + 0.001], W).lines).toBe(2);
  });

  it('a word wider than the block is never split: it stands on its own line and runs past the right edge', () => {
    const l = layoutFlow([40, 500, 40], W);
    expect(l.placed).toEqual([
      { x: TEXT_PAD_X, line: 0 },
      { x: TEXT_PAD_X, line: 1 },
      { x: TEXT_PAD_X, line: 2 },
    ]);
    expect(l.placed[1]!.x + 500).toBeGreaterThan(W);
    // First in the flow: also on line 0 alone.
    expect(layoutFlow([500, 40], W).placed).toEqual([
      { x: TEXT_PAD_X, line: 0 },
      { x: TEXT_PAD_X, line: 1 },
    ]);
  });

  it('a new width re-lays out the flow; the height is lines × line height, at least one line', () => {
    const widths = [60, 60, 60, 60];
    expect(layoutFlow(widths, 1000).lines).toBe(1);
    expect(layoutFlow(widths, 200).lines).toBe(2);
    expect(layoutFlow(widths, 100).lines).toBe(4);
    expect(layoutFlow([], 100)).toEqual({ placed: [], lines: 1 });
    expect(heightForLines(0)).toBe(LINE_HEIGHT);
    expect(heightForLines(3)).toBe(3 * LINE_HEIGHT);
  });
});
