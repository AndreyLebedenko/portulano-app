// Step 3.3: splitting one pass of the zone into words, by a gap and by a dash under
// the baseline (Р-5.4, author's decision of 23.11.2026). Pure functions.

import { describe, expect, it } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import type { ZoneMetrics } from '../src/model/inkNormalize';
import { DASH_BELOW, DASH_MAX_SLOPE, DASH_MIN_LENGTH, WORD_GAP, isSpaceDash, splitWords } from '../src/model/wordSplit';
import { ZONE_BASELINE, ZONE_X_HEIGHT } from '../src/view/layout';
import { bar, word } from './helpers/handwriting';

const ZONE: ZoneMetrics = { baseline: 140, xHeight: 25 };
const GAP = WORD_GAP * ZONE.xHeight; // 30 px
/** The shortest dash, px. */
const MIN_DASH = DASH_MIN_LENGTH * ZONE.xHeight; // 25 px

/** A word written at the guides from x0. */
const w = (text: string, x0: number) => word(text, { h: 25, base: 140, x0 });
/** A dash below the baseline from x0 to x1, `dy` under it. */
const dash = (x0: number, x1: number, dy = 15) => bar(x0, 140 + dy, x1, 140 + dy);
/** x extent [min, max] of the strokes. */
const extent = (ss: readonly Stroke[]): [number, number] => {
  const xs = ss.flatMap((s) => s.points.map((p) => p.x));
  return [Math.min(...xs), Math.max(...xs)];
};

describe('the zone guides and the thresholds', () => {
  it('constants: gap 1.2 x-heights (30 px), dash at least 1 x-height long, slope 0.3, 0.2 x-height under the baseline', () => {
    expect([ZONE_BASELINE, ZONE_X_HEIGHT]).toEqual([ZONE.baseline, ZONE.xHeight]);
    expect([WORD_GAP, DASH_MIN_LENGTH, DASH_MAX_SLOPE, DASH_BELOW]).toEqual([1.2, 1, 0.3, 0.2]);
    expect(GAP).toBe(30);
  });
});

describe('splitWords: by the gap', () => {
  it('one word stays one word, whatever its letters (the gaps between them are far below the threshold)', () => {
    expect(splitWords(w('dolly', 20), ZONE)).toHaveLength(1);
    expect(splitWords(w('ono', 20), ZONE)[0]).toHaveLength(3);
  });

  it('two and three words apart', () => {
    const [a, b, c] = [w('ono', 20), w('dolly', 160), w('o', 400)];
    expect(splitWords([...a, ...b], ZONE)).toEqual([a, b]);
    const three = splitWords([...a, ...b, ...c], ZONE);
    expect(three).toEqual([a, b, c]);
    expect(three.map((x) => extent(x)[0])).toEqual([extent(a)[0], extent(b)[0], extent(c)[0]]);
  });

  it('a gap a little under the threshold is one word, equal or a little over splits', () => {
    const left = bar(0, 100, 40, 100); // x 0…40
    const at = (gap: number) => splitWords([left, bar(40 + gap, 100, 80 + gap, 100)], ZONE).length;
    expect(at(GAP - 0.01)).toBe(1);
    expect(at(GAP)).toBe(2);
    expect(at(GAP + 0.01)).toBe(2);
    expect(at(0)).toBe(1);
    expect(at(-10)).toBe(1); // overlapping
  });

  it('the gap is measured against the whole group, not the last stroke (a long stroke reaches over the next ones)', () => {
    const long = bar(0, 100, 200, 100);
    const small = bar(60, 90, 70, 90); // inside the long one
    const near = bar(200 + GAP - 1, 100, 260, 100);
    expect(splitWords([long, small, near], ZONE)).toHaveLength(1);
    expect(splitWords([long, small, bar(200 + GAP, 100, 260, 100)], ZONE)).toHaveLength(2);
  });

  it('a stroke written later inside a word (a dot, a bar, a correction) stays in its word and keeps the writing order', () => {
    const a = w('ono', 20); // x 20…~96
    const b = w('dolly', 200);
    const dot = bar(30, 60, 32, 60); // above the first word, written last
    const words = splitWords([...a, ...b, dot], ZONE);
    expect(words).toHaveLength(2);
    expect(words[0]).toEqual([...a, dot]);
    expect(words[1]).toEqual(b);
  });

  it('words come in x order, not in the order they were written', () => {
    const left = w('ono', 20);
    const mid = w('o', 200);
    const right = w('dolly', 400);
    expect(splitWords([...right, ...left, ...mid], ZONE)).toEqual([left, mid, right]);
    expect(splitWords([...mid, ...right, ...left], ZONE)).toEqual([left, mid, right]);
    expect(splitWords([...mid, ...left], ZONE).map((x) => extent(x)[0])).toEqual([extent(left)[0], extent(mid)[0]]);
  });

  it('no strokes, empty strokes: no words', () => {
    expect(splitWords([], ZONE)).toEqual([]);
    expect(splitWords([{ ...bar(0, 0, 1, 1), points: [] }], ZONE)).toEqual([]);
  });
});

describe('isSpaceDash: a dash below the baseline', () => {
  it('a long, nearly horizontal stroke wholly below the baseline is a dash (also a tilted one)', () => {
    expect(isSpaceDash(dash(100, 160), ZONE)).toBe(true);
    expect(isSpaceDash(bar(100, 150, 160, 158), ZONE)).toBe(true); // tilted: 8 / 60
    expect(isSpaceDash(dash(100, 100 + MIN_DASH), ZONE)).toBe(true); // exactly the minimum length
  });

  it('is not one when it crosses the baseline, lies on it, is vertical, is short, or is steep', () => {
    expect(isSpaceDash(bar(100, 130, 160, 150), ZONE)).toBe(false); // starts above the baseline
    expect(isSpaceDash(bar(100, 140, 160, 140), ZONE)).toBe(false); // on the baseline: the bottom bar of a letter
    expect(isSpaceDash(bar(100, 144.99, 160, 144.99), ZONE)).toBe(false); // a hair too close
    expect(isSpaceDash(bar(100, 145, 160, 145), ZONE)).toBe(true); // exactly 0.2 x-height under
    expect(isSpaceDash(bar(100, 145, 100, 195), ZONE)).toBe(false); // vertical
    expect(isSpaceDash(dash(100, 100 + MIN_DASH - 0.1), ZONE)).toBe(false); // short
    expect(isSpaceDash(bar(100, 150, 160, 150 + 0.3 * 60 + 1), ZONE)).toBe(false); // steeper than 0.3
    expect(isSpaceDash(bar(100, 150, 160, 150 + 0.3 * 60), ZONE)).toBe(true);
    expect(isSpaceDash({ ...dash(100, 160), points: [] }, ZONE)).toBe(false);
  });

  it('a hyphen written on the guides (above the baseline) and the letters of a word are not dashes', () => {
    for (const s of [...w('-', 100), ...w('dolly', 20), ...w('pypy', 20), ...w('.', 50), ...w(',', 50)]) expect(isSpaceDash(s, ZONE)).toBe(false);
  });
});

describe('splitWords: the dash', () => {
  it('splits words that touch (no gap) at its centre; the dash is not in any word', () => {
    const run = [...w('ono', 20), ...w('ono', 20 + 76)]; // six letters in a row: no gap anywhere
    expect(splitWords(run, ZONE)).toHaveLength(1);
    const d = dash(80, 130); // centre 105: after the third letter (the strokes of the fourth start at 96)
    const words = splitWords([...run, d], ZONE);
    expect(words).toHaveLength(2);
    expect(words[0]).toEqual(run.slice(0, 3));
    expect(words[1]).toEqual(run.slice(3));
    expect(words.flat()).not.toContain(d);
    expect(words.flat()).toHaveLength(run.length);
  });

  it('a stroke goes to the side where its centre is; words stay in x order', () => {
    const [a, b] = [w('o', 20), w('o', 60)];
    expect(splitWords([...b, ...a, dash(40, 70)], ZONE)).toEqual([a, b]); // centre 55
    // A dash far from the words takes nothing in and puts nothing out.
    expect(splitWords([...a, dash(500, 560)], ZONE)).toEqual([a]);
  });

  it('a dash that has no words around it adds nothing: alone, at the edges, twice in a row', () => {
    const a = w('ono', 100);
    expect(splitWords([dash(0, 60)], ZONE)).toEqual([]);
    expect(splitWords([dash(0, 60), dash(70, 130)], ZONE)).toEqual([]);
    expect(splitWords([dash(0, 40), ...a, dash(300, 360)], ZONE)).toEqual([a]);
    expect(splitWords([...a, dash(300, 360), dash(380, 440)], ZONE)).toEqual([a]);
  });

  it('two dashes make three words out of touching strokes', () => {
    const run = [...w('o', 20), ...w('o', 47.5), ...w('o', 75)];
    const words = splitWords([...run, dash(20, 60), dash(50, 90)], ZONE); // centres 40 and 70
    expect(words.map((x) => x.length)).toEqual([1, 1, 1]);
  });

  it('a gap and a dash together: the dash splits the group with no gap, the gap separates the third word', () => {
    const left = [...w('o', 20), ...w('o', 47.5)];
    const right = w('dolly', 300);
    const words = splitWords([...left, ...right, dash(30, 70)], ZONE); // centre 50
    expect(words).toEqual([left.slice(0, 1), left.slice(1), right]);
  });

  it('a hyphen on the guides does not split: it is ink of the word', () => {
    const words = splitWords([...w('ono', 20), ...w('-', 98)], ZONE); // 2 px after "ono"
    expect(words).toHaveLength(1);
    expect(words[0]).toHaveLength(4);
  });
});
