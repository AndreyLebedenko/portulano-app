// Step 3.3: the space in the input zone — several words in one pass, split by the gap
// or by the dash under the baseline; the pass goes in as ONE step of the block's
// history (Р-5.4, author's decision of 23.11.2026; М-12).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { appendWord, insertWords, replaceWithWords } from '../src/model/edits';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { History, type Command } from '../src/model/history';
import { Page, type Block } from '../src/model/page';
import { LINE_HEIGHT, type InkGlyph } from '../src/model/textFlow';
import type { TextObject } from '../src/model/textObject';
import { WORD_PAUSE_MS, WordPause } from '../src/model/wordPause';
import { TextFocus } from '../src/app/textFocus';
import type { PenHost } from '../src/app/penTools';
import { ZONE_BASELINE, ZONE_H, ZONE_X_HEIGHT } from '../src/view/layout';
import { bar, word } from './helpers/handwriting';

const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };
const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });

/** A word written at the guides (zone coordinates), from x0. */
const w = (text: string, x0: number) => word(text, { h: ZONE_X_HEIGHT, base: ZONE_BASELINE, x0 });
/** A dash under the baseline (zone coordinates), 15 px below it. */
const dash = (x0: number, x1: number) => bar(x0, ZONE_BASELINE + 15, x1, ZONE_BASELINE + 15);

/** A stored word with a tag (the y of the first point) and a width. */
function mk(tag: number, width: number): InkGlyph {
  const strokes: Stroke[] = [
    {
      tool: 0,
      color: 0x1d1d1fff,
      width: 2,
      quantStep: 1 / 128,
      points: [
        { x: 0, y: -tag, pressure: 0.5, t: 0 },
        { x: width, y: 0, pressure: 0.5, t: 8 },
      ],
    },
  ];
  return { type: 'ink', width, strokes };
}

function setup() {
  let t = 1000;
  let n = 0;
  return new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => (t += 1), () => `id${n++}`);
}

/** Strokes counts of the words of the flow. */
const counts = (t: TextObject) => t.items.map((it) => (it.type === 'ink' ? it.strokes.length : 0));

describe('phrase in the zone: several words in one pass', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(widths = [100, 100, 100]) {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: 0 })!;
    widths.forEach((wd, i) => appendWord(page, t, mk(i + 1, wd)));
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
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    return { page, t, tf, log, toasts, history, old: t.items.slice() };
  }

  /** Writes the strokes (zone coordinates) one after another, as the pen does. */
  function write(tf: TextFocus, strokes: readonly Stroke[]): void {
    for (const s of strokes) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      expect(g).not.toBeNull();
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  function tap(tf: TextFocus, x: number, y = 10): void {
    const g = tf.down([pt(x, y)])!;
    g.up();
  }

  const fresh = (t: TextObject, old: readonly unknown[]) => t.items.flatMap((it, i) => (old.includes(it) ? [] : [i]));

  it('three words with gaps go in at the cursor in x order, as one history step; the cursor stands after the last one', () => {
    const { t, tf, log, history, old } = make();
    tap(tf, 115); // gap 1
    expect(tf.cursorIndex).toBe(1);
    const phrase = [...w('ono', 20), ...w('dolly', 160), ...w('o', 420)];
    write(tf, phrase);
    expect(tf.pending).toHaveLength(phrase.length);
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(t.items).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(t.items).toHaveLength(6);
    expect(fresh(t, old)).toEqual([1, 2, 3]);
    expect(counts(t).slice(1, 4)).toEqual([3, 7, 1]); // ono, dolly, o
    expect([t.items[0], ...t.items.slice(4)]).toEqual(old);
    expect(tf.cursorIndex).toBe(4);
    expect(log).toHaveLength(1);
    expect(history.sizes).toEqual({ undo: 1, redo: 0 });

    // Undo takes the whole phrase out in ONE step; the cursor goes where it began.
    const snapshot = t.items.slice();
    tf.afterHistory(history.undo(), false);
    expect(t.items).toEqual(old);
    expect(tf.cursorIndex).toBe(1);
    expect(history.canUndo).toBe(false);
    // Redo puts the very same words back; the cursor goes after the last one.
    tf.afterHistory(history.redo(), true);
    expect(t.items).toEqual(snapshot);
    expect(t.items.every((it, i) => it === snapshot[i])).toBe(true);
    expect(tf.cursorIndex).toBe(4);
    expect(history.canRedo).toBe(false);
  });

  it('the order of the words is by x, not by the time they were written', () => {
    const { t, tf, old } = make([]);
    // The right word first, then the left one, then the middle one.
    write(tf, [...w('dolly', 420), ...w('ono', 20), ...w('o', 220)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fresh(t, old)).toEqual([0, 1, 2]);
    expect(counts(t)).toEqual([3, 1, 7]); // ono (left), o (middle), dolly (right)
  });

  it('a stroke added later to an earlier word (a dot above it) stays in that word', () => {
    const { t, tf } = make([]);
    const dot = bar(40, ZONE_BASELINE - 45, 42, ZONE_BASELINE - 45);
    write(tf, [...w('ono', 20), ...w('o', 260), dot]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(counts(t)).toEqual([4, 1]);
  });

  it('a phrase replaces the selected word: one step, the cursor after the last new word; undo brings the old word back', () => {
    const { t, tf, log, history, old } = make();
    tap(tf, 160); // word 1 (x 122…222)
    expect(tf.selectedIndex).toBe(1);
    write(tf, [...w('o', 20), ...w('ono', 200)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(4);
    expect(t.items[0]).toBe(old[0]);
    expect(counts(t)).toEqual([1, 1, 3, 1]);
    expect(t.items[3]).toBe(old[2]);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 3]);
    expect(log).toHaveLength(1);
    tf.afterHistory(history.undo(), false);
    expect(t.items).toEqual(old);
    expect(t.items[1]).toBe(old[1]);
    expect(tf.cursorIndex).toBe(2); // after the restored word, as in step 3.2
    expect(history.canUndo).toBe(false);
  });

  it('the pass without a gap or a dash stays one word', () => {
    const { t, tf } = make([]);
    write(tf, [...w('ono', 20), ...w('ono', 96)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(1);
    expect(counts(t)).toEqual([6]);
  });
});

describe('the dash under the baseline', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(words: InkGlyph[] = []) {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: 0 })!;
    words.forEach((g) => appendWord(page, t, g));
    const log: Command[] = [];
    const toasts: string[] = [];
    const host: PenHost = {
      page,
      pageCam: { x: 0, y: 0, scale: 1 },
      ceilingText: 'C',
      record: (cmd) => void (cmd && log.push(cmd)),
      changed: () => {},
      drawFinished: () => {},
      redrawMain: () => {},
      toast: (m) => void toasts.push(m),
    };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    return { page, t, tf, log, toasts };
  }

  function write(tf: TextFocus, strokes: readonly Stroke[]): void {
    for (const s of strokes) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  const ys = (g: InkGlyph) => g.strokes.flatMap((s) => s.points.map((p) => p.y));

  it('the dash separates words that touch and is not ink: no stroke of it is in any word', () => {
    const { t, tf } = make();
    const run = [...w('ono', 20), ...w('ono', 96)]; // six letters in a row, no gap
    write(tf, [...run, dash(80, 130)]); // centre 105
    // The dash ended the pass: no pause needed.
    expect(t.items).toHaveLength(2);
    expect(counts(t)).toEqual([3, 3]);
    for (const it of t.items) expect(Math.max(...ys(it as InkGlyph))).toBeLessThanOrEqual(0.01); // nothing below the line: the dash (15 px under) is not there
    expect(tf.pending).toHaveLength(0);
  });

  it('a dash as the last stroke ends the pass at once; without it the pass waits for the pause', () => {
    const a = make();
    write(a.tf, w('ono', 20));
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(a.t.items).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(a.t.items).toHaveLength(1);

    const b = make();
    write(b.tf, w('ono', 20));
    expect(b.t.items).toHaveLength(0);
    write(b.tf, [dash(120, 170)]); // pen-up of the dash: no timers advanced
    expect(b.t.items).toHaveLength(1);
    expect(b.log).toHaveLength(1);
    expect(b.tf.pending).toHaveLength(0);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 3); // the pause timer was cancelled: nothing more
    expect(b.t.items).toHaveLength(1);
    expect(b.log).toHaveLength(1);
  });

  it('each pass ended by a dash lands after the previous one: word, dash, word, dash makes two words in order', () => {
    const { t, tf, log } = make();
    write(tf, [...w('ono', 20), dash(120, 170)]);
    write(tf, [...w('o', 20), dash(60, 110)]);
    expect(counts(t)).toEqual([3, 1]);
    expect(log).toHaveLength(2);
    expect(tf.cursorIndex).toBe(2);
  });

  it('a dash with no words around it inserts nothing: no step, no toast, nothing left in the zone', () => {
    const { t, tf, log, toasts } = make([mk(1, 100), mk(2, 100)]);
    write(tf, [dash(300, 360)]);
    expect(t.items).toHaveLength(2);
    expect(log).toHaveLength(0);
    expect(toasts).toHaveLength(0);
    expect(tf.pending).toHaveLength(0);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(log).toHaveLength(0);
  });

  it('a dash alone with a handwritten word selected that has no ink on one of its sides (step 3.4): no step, one toast, the word stays selected', () => {
    const { t, tf, log, toasts } = make([mk(1, 100), mk(2, 100)]);
    const g = tf.down([pt(60, 10)])!; // tap word 0
    g.up();
    expect(tf.selectedIndex).toBe(0);
    write(tf, [dash(300, 360)]); // far right of the 100-wide word: no ink on its right side
    expect(t.items).toHaveLength(2);
    expect(log).toHaveLength(0);
    expect(toasts).toHaveLength(1);
    expect(tf.pending).toHaveLength(0);
    expect(tf.selectedIndex).toBe(0);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(log).toHaveLength(0);
  });

  it('a dash at the edge of the pass takes no empty word in: dash, word, dash around one word give one word', () => {
    const { t, tf } = make();
    write(tf, w('ono', 200));
    write(tf, [dash(20, 80)]); // ends the pass: the word goes in; a later dash left of everything adds nothing
    expect(t.items).toHaveLength(1);
    write(tf, [dash(20, 80)]);
    expect(t.items).toHaveLength(1);
  });

  it('a hyphen written on the guides is ink and does not end the pass', () => {
    const { t, tf } = make();
    write(tf, [...w('ono', 20), ...w('-', 110)]);
    expect(t.items).toHaveLength(0);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(counts(t)).toEqual([4]);
  });

  it('WordPause: a stroke that ends the pass flushes at pen-up; a pass of only ink waits', () => {
    const words: Stroke[][] = [];
    const pass = new WordPause((s) => words.push(s), undefined, WORD_PAUSE_MS, (s) => s.points.length === 2);
    const ink = w('o', 20)[0]!;
    const end: Stroke = { ...ink, points: ink.points.slice(0, 2) };
    pass.penDown();
    pass.penUp(ink);
    expect(words).toHaveLength(0);
    pass.penDown();
    pass.penUp(end);
    expect(words).toHaveLength(1);
    expect(words[0]).toEqual([ink, end]);
    expect(pass.pending).toBe(false);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(words).toHaveLength(1);
  });
});

describe('an unfinished phrase: exit, undo, page change', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make() {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: 0 })!;
    appendWord(page, t, mk(1, 100));
    appendWord(page, t, mk(2, 100));
    const history = new History();
    const log: Command[] = [];
    const host: PenHost = {
      page,
      pageCam: { x: 0, y: 0, scale: 1 },
      ceilingText: 'C',
      record: (cmd) => {
        if (!cmd) return;
        log.push(cmd);
        history.push(cmd);
      },
      changed: () => {},
      drawFinished: () => {},
      redrawMain: () => {},
      toast: () => {},
    };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    return { page, t, tf, history, log, old: t.items.slice() };
  }

  function write(tf: TextFocus, strokes: readonly Stroke[]): void {
    for (const s of strokes) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  const phrase = () => [...w('ono', 20), ...w('o', 200), ...w('ono', 330)];

  it('exit (also a page switch) puts all words of the unfinished pass in, as one step; the timer adds nothing more', () => {
    const { t, tf, log } = make();
    write(tf, phrase());
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(t.items).toHaveLength(2);
    tf.exit();
    expect(counts(t)).toEqual([1, 1, 3, 1, 3]); // the old two, then ono, o, ono at the cursor (the end)
    expect(t.items).toHaveLength(5);
    expect(log).toHaveLength(1);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 3);
    expect(t.items).toHaveLength(5);
    expect(log).toHaveLength(1);
  });

  it('undo (the app flushes first) inserts the phrase, then one step takes all of it out again', () => {
    const { t, tf, history, old } = make();
    write(tf, phrase());
    tf.flush(); // as undoRedo() in the app
    expect(t.items).toHaveLength(5);
    tf.afterHistory(history.undo(), false);
    expect(t.items).toEqual(old);
    expect(tf.cursorIndex).toBe(2);
    expect(history.canUndo).toBe(false);
    tf.afterHistory(history.redo(), true);
    expect(t.items).toHaveLength(5);
    expect(tf.cursorIndex).toBe(5);
  });

  it('an unfinished phrase and a selected word: exit puts the whole phrase in place of the word', () => {
    const { t, tf, old } = make();
    const g = tf.down([pt(60, 10)])!; // tap word 0
    g.up();
    write(tf, phrase());
    tf.exit();
    expect(t.items).toHaveLength(4); // 2 − 1 + 3
    expect(t.items[3]).toBe(old[1]);
    expect(counts(t).slice(0, 3)).toEqual([3, 1, 3]);
  });

  it('entering another block drops the unfinished phrase without inserting it', () => {
    const { page, t, tf, log } = make();
    write(tf, phrase());
    const other = page.addText({ x: 0, y: 300 })!;
    tf.enter(other);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 3);
    expect(t.items).toHaveLength(2);
    expect(other.items).toHaveLength(0);
    expect(log).toHaveLength(0);
    expect(tf.pending).toHaveLength(0);
  });
});

describe('the page ceiling for a phrase', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A 160 wide block in the bottom line of the page: it holds two words of "ono" in a line, a third would start a second line. */
  function make() {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!;
    const toasts: string[] = [];
    const log: Command[] = [];
    const host: PenHost = {
      page,
      pageCam: { x: 0, y: -t.bounds.y, scale: 1 }, // screen = block coordinates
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

  function write(tf: TextFocus, strokes: readonly Stroke[]): void {
    for (const s of strokes) {
      const pts = s.points.map((p) => pt(p.x + zone.x, p.y + zone.y, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  it('a phrase that fits is inserted; one more word that makes the block grow past the ceiling refuses the whole phrase', () => {
    const fits = make();
    write(fits.tf, [...w('ono', 20), ...w('ono', 200)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fits.t.items).toHaveLength(2);
    expect(fits.t.bounds.h).toBe(LINE_HEIGHT);
    expect(fits.toasts).toEqual([]);

    const { t, tf, toasts, log } = make();
    const hash = t.contentHash;
    write(tf, [...w('ono', 20), ...w('ono', 200), ...w('ono', 380)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(0); // not even the first two
    expect(t.contentHash).toBe(hash);
    expect(log).toHaveLength(0);
    expect(toasts).toEqual(['Фраза не вставлена: страница не больше C']);
    expect(tf.cursorIndex).toBe(0);
    expect(tf.pending).toHaveLength(0);
  });

  it('a refused phrase over a selected word keeps the word and the selection; the pure edits refuse too', () => {
    const { page, t, tf, toasts } = make();
    appendWord(page, t, mk(1, 140));
    const g = tf.down([pt(60, 10)])!; // tap the word
    g.up();
    expect(tf.selectedIndex).toBe(0);
    write(tf, [...w('ono', 20), ...w('ono', 200), ...w('ono', 380)]);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(1);
    expect(tf.selectedIndex).toBe(0);
    expect(toasts).toHaveLength(1);
    expect(insertWords(page, t, 0, [mk(2, 100), mk(3, 100)])).toBeNull();
    expect(replaceWithWords(page, t, 0, [mk(2, 100), mk(3, 100)])).toBeNull();
    expect(insertWords(page, t, 0, [])).toBeNull();
    expect(replaceWithWords(page, t, 0, [])).toBeNull();
  });
});

describe('the pure edits of a phrase', () => {
  it('insertWords and replaceWithWords: one FlowEdit, the cursor hints cover the whole phrase', () => {
    const page = setup();
    const t = page.addText({ x: 0, y: 0 })!;
    [1, 2, 3].forEach((i) => appendWord(page, t, mk(i, 50)));
    const old = t.items.slice();
    const a = insertWords(page, t, 1, [mk(7, 20), mk(8, 20), mk(9, 20)])!;
    expect(t.items).toHaveLength(6);
    expect([a.cursorUndo, a.cursorRedo]).toEqual([1, 4]);
    a.undo();
    expect(t.items).toEqual(old);
    a.redo();
    expect(t.items).toHaveLength(6);
    a.undo();
    const b = replaceWithWords(page, t, 1, [mk(7, 20), mk(8, 20)])!;
    expect(t.items).toHaveLength(4);
    expect([b.cursorUndo, b.cursorRedo]).toEqual([2, 3]);
    b.undo();
    expect(t.items).toEqual(old);
  });
});
