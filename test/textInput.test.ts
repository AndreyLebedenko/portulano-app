// Step 3.1: normalization of a handwritten word (Р-5.4, М-12), the word pause and
// the flow layout (М-11).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import { CORE_DENSITY, SMALL_MARK, crossings, normalizeWord, wordBody, type ZoneMetrics } from '../src/model/inkNormalize';
import { LINE_HEIGHT, SPACE_WIDTH, TEXT_PAD_X, X_HEIGHT, heightForLines, layoutFlow } from '../src/model/textFlow';
import { WORD_PAUSE_MS, WordPause } from '../src/model/wordPause';
import { word } from './helpers/handwriting';

const ZONE: ZoneMetrics = { baseline: 140, xHeight: 50 };

/** y extent of the normalized glyph (glyph coordinates: baseline 0, up negative). */
function yRange(strokes: readonly Stroke[]): [number, number] {
  const ys = strokes.flatMap((s) => s.points.map((p) => p.y));
  return [Math.min(...ys), Math.max(...ys)];
}

describe('normalization: bbox, baseline, scale (Р-5.4)', () => {
  for (const h of [30, 50, 90]) {
    it(`a word without ascenders/descenders written ${h} px high gets the x-height ${X_HEIGHT} and sits on the baseline`, () => {
      const n = normalizeWord(word('ono', { h, base: 150 }), ZONE)!;
      expect(n.baseline).toBeCloseTo(150, 0);
      expect(n.mainHeight / h).toBeCloseTo(1, 1);
      const [top, bottom] = yRange(n.glyph.strokes);
      expect(top).toBeCloseTo(-X_HEIGHT, 0);
      expect(bottom).toBeCloseTo(0, 0);
    });
  }

  it('ascenders do not change the scale: the body, not the full height, becomes the x-height', () => {
    const h = 50;
    const n = normalizeWord(word('dolly', { h, base: 150 }), ZONE)!;
    // Full ink height is 2.8 h (ascenders 2 h, descender 0.8 h); the body is h.
    expect(n.mainHeight / h).toBeGreaterThan(0.9);
    expect(n.mainHeight / h).toBeLessThan(1.15);
    expect(n.scale).toBeCloseTo(X_HEIGHT / n.mainHeight, 12);
    const [top] = yRange(n.glyph.strokes);
    expect(top).toBeLessThan(-1.8 * X_HEIGHT); // the ascender rises above the body
    expect(top).toBeGreaterThan(-2.3 * X_HEIGHT);
  });

  it('descenders do not move the baseline: у/р hang below it', () => {
    const h = 60;
    const n = normalizeWord(word('pypy', { h, base: 150 }), ZONE)!;
    expect(Math.abs(n.baseline - 150)).toBeLessThan(0.1 * h);
    const [, bottom] = yRange(n.glyph.strokes);
    expect(bottom).toBeGreaterThan(0.6 * X_HEIGHT); // descender ≈ 0.8 x-height below the line
    expect(n.mainHeight / h).toBeCloseTo(1, 1);
  });

  it('a word with a trailing comma or dot keeps its baseline and scale', () => {
    for (const w of ['ono,', 'nono.']) {
      const n = normalizeWord(word(w, { h: 50, base: 150 }), ZONE)!;
      expect(n.baseline).toBeCloseTo(150, 0);
      expect(n.mainHeight).toBeCloseTo(50, 0);
    }
  });

  it('a dot or comma written alone gets the nominal zone scale and the zone guide line (not blown up)', () => {
    for (const w of ['.', ',', '-']) {
      const n = normalizeWord(word(w, { h: 50, base: ZONE.baseline }), ZONE)!;
      expect(n.scale).toBe(X_HEIGHT / ZONE.xHeight);
      expect(n.baseline).toBe(ZONE.baseline);
    }
    const dot = normalizeWord(word('.', { h: 50, base: ZONE.baseline }), ZONE)!;
    const [top, bottom] = yRange(dot.glyph.strokes);
    expect(bottom - top).toBeLessThan(0.2 * X_HEIGHT);
    expect(bottom).toBeCloseTo(0, 5);
    // A comma hangs below the line.
    const comma = normalizeWord(word(',', { h: 50, base: ZONE.baseline }), ZONE)!;
    expect(yRange(comma.glyph.strokes)[1]).toBeGreaterThan(0.2 * X_HEIGHT);
  });

  it('small-mark threshold: ink lower than SMALL_MARK of the zone x-height', () => {
    const tiny = word('n', { h: ZONE.xHeight * SMALL_MARK * 0.9 });
    expect(normalizeWord(tiny, ZONE)!.scale).toBe(X_HEIGHT / ZONE.xHeight);
    const small = word('n', { h: ZONE.xHeight * SMALL_MARK * 1.2 });
    expect(normalizeWord(small, ZONE)!.scale).toBeGreaterThan(X_HEIGHT / ZONE.xHeight);
  });

  it('glyph x starts at the left of the ink; width is the scaled ink width; strokes keep style, width scales', () => {
    const src = word('ono', { x0: 333, h: 50 });
    const n = normalizeWord(src, ZONE)!;
    const xs = n.glyph.strokes.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBeCloseTo(n.glyph.width, 9);
    const srcXs = src.flatMap((s) => s.points.map((p) => p.x));
    expect(n.glyph.width).toBeCloseTo((Math.max(...srcXs) - Math.min(...srcXs)) * n.scale, 9);
    const s0 = n.glyph.strokes[0]!;
    expect(s0.color).toBe(src[0]!.color);
    expect(s0.width).toBe(Math.fround(src[0]!.width * n.scale));
    expect(Number.isInteger(Math.log2(s0.quantStep))).toBe(true);
    expect(s0.points[0]!.t).toBe(src[0]!.points[0]!.t);
  });

  it('deterministic: the same strokes give the same glyph; position in the zone does not matter', () => {
    const a = normalizeWord(word('dolly', { x0: 10, base: 120 }), ZONE)!;
    const b = normalizeWord(word('dolly', { x0: 10, base: 120 }), ZONE)!;
    expect(a).toEqual(b);
    const c = normalizeWord(word('dolly', { x0: 400, base: 160 }), ZONE)!;
    expect(c.glyph.width).toBeCloseTo(a.glyph.width, 6);
    expect(yRange(c.glyph.strokes)[0]).toBeCloseTo(yRange(a.glyph.strokes)[0], 6);
  });

  it('no ink → null', () => {
    expect(normalizeWord([], ZONE)).toBeNull();
  });

  it('crossing profile: a horizontal stroke does not count, the body run is ≥ CORE_DENSITY of the peak', () => {
    const [n] = word('n', { h: 40, base: 100 });
    expect(crossings([n!], 80)).toBe(2); // both legs
    expect(crossings([n!], 101)).toBe(0);
    const l = word('loll', { h: 40, base: 100 });
    const body = wordBody(l, 20, 100, 2.5);
    expect(body.bottom).toBe(100);
    expect(body.top).toBeCloseTo(60, 0); // not 20: ascender rows have 3 of 5 crossings
    expect(3 / 5).toBeLessThan(CORE_DENSITY);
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
