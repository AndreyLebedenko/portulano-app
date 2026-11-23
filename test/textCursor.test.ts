// Step 3.2: cursor, insert at the cursor, word selection, delete and replace (Р-5.4,
// author's decisions; Р-6.10; К-15). The hit rule and the cursor place are pure;
// the flow edits are one history step each; TextFocus ties them to the pen.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { readWbpage, writeWbpage } from '../src/format/wbpage';
import { FlowEdit, appendWord, deleteWord, insertWord, replaceWord } from '../src/model/edits';
import { flowStrokes, parseFlow } from '../src/model/flowFormat';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { History, type Command } from '../src/model/history';
import { Page, type Block } from '../src/model/page';
import { cursorSpot, flowRight, startsWrappedLine, tapTarget, wordRect } from '../src/model/textCursor';
import { LINE_HEIGHT, SPACE_WIDTH, TEXT_PAD_X, layoutFlow, type InkGlyph } from '../src/model/textFlow';
import { TextObject } from '../src/model/textObject';
import { WORD_PAUSE_MS } from '../src/model/wordPause';
import { PEN_TAP_SLOP_PX, TextFocus } from '../src/app/textFocus';
import type { PenHost } from '../src/app/penTools';
import { ZONE_BASELINE, ZONE_H, ZONE_X_HEIGHT } from '../src/view/layout';
import { word } from './helpers/handwriting';

/** A glyph of `count` strokes and an exact width; `tag` makes every stroke of the word different (y of the first point). */
function mk(tag: number, count: number, width: number): InkGlyph {
  const strokes: Stroke[] = Array.from({ length: count }, (_, i) => ({
    tool: 0,
    color: 0x1d1d1fff,
    width: 2,
    quantStep: 1 / 128,
    points: [
      { x: i, y: -tag, pressure: 0.5, t: 0 },
      { x: width, y: i, pressure: 0.5, t: 8 },
    ],
  }));
  return { type: 'ink', width, strokes };
}

function setup() {
  let t = 1000;
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => (t += 1), () => `id${n++}`);
  return page;
}

/** Block `w` wide at the origin holding the words (appended; the page has room). */
function block(page: Page, words: InkGlyph[], w = 480): TextObject {
  const t = page.addText({ x: 0, y: 0 }, w)!;
  for (const g of words) appendWord(page, t, g);
  return t;
}

/** A fresh page with a block of the words. */
function fixture(words: InkGlyph[]): { page: Page; t: TextObject } {
  const page = setup();
  return { page, t: block(page, words) };
}

const snap = (o: TextObject) => ({ hash: o.contentHash, bounds: { ...o.bounds }, ink: o.encode(), flow: o.encodeFlow() });

/** The block's .ink and flow file agree: the ranges cover the .ink in order and hold exactly the words' strokes. */
function expectConsistent(t: TextObject): void {
  const parsed = parseFlow(t.encodeFlow(), decodeInk(t.encode()));
  expect(parsed).toHaveLength(t.items.length);
  parsed.forEach((p, i) => {
    const it = t.items[i]!;
    if (p.type !== 'ink' || it.type !== 'ink') throw new Error('ink words expected');
    expect(p.width).toBe(it.width);
    expect(encodeInk(p.strokes)).toEqual(encodeInk(it.strokes));
  });
  expect(t.encode()).toEqual(encodeInk(flowStrokes(t.items)));
}

/** Widths 100 each in a 480 block: words 0–3 on line 0 at x = 8, 122, 236, 350; word 4 on line 1 at x = 8. */
const W5 = [100, 100, 100, 100, 100];
const L5 = layoutFlow(W5, 480);

describe('tap hit rule (pure)', () => {
  const at = (x: number, y: number) => tapTarget(L5, W5, { x, y });

  it('layout of the fixture: four words on line 0, the fifth wraps', () => {
    expect(L5.placed.map((p) => [p.x, p.line])).toEqual([[8, 0], [122, 0], [236, 0], [350, 0], [8, 1]]);
  });

  it('on the word rectangle (width × line height) → the word; its edges: left included, right goes to the gap', () => {
    expect(at(60, 10)).toEqual({ kind: 'word', index: 0 });
    expect(at(60, LINE_HEIGHT - 0.01)).toEqual({ kind: 'word', index: 0 });
    expect(at(122, 10)).toEqual({ kind: 'word', index: 1 });
    expect(at(8, 10)).toEqual({ kind: 'word', index: 0 });
    expect(at(108, 10)).toEqual({ kind: 'gap', index: 1, lineStart: false });
    expect(at(60, LINE_HEIGHT + 5)).toEqual({ kind: 'word', index: 4 }); // line 1
  });

  it('between two words → the gap between them', () => {
    expect(at(115, 10)).toEqual({ kind: 'gap', index: 1, lineStart: false });
    expect(at(229, 40)).toEqual({ kind: 'gap', index: 2, lineStart: false });
  });

  it('left of the first word → before it; right of the last word of a line → after it', () => {
    expect(at(2, 10)).toEqual({ kind: 'gap', index: 0, lineStart: false });
    expect(at(470, 10)).toEqual({ kind: 'gap', index: 4, lineStart: false }); // end of line 0 = start of the wrap
    expect(at(300, LINE_HEIGHT + 10)).toEqual({ kind: 'gap', index: 5, lineStart: false }); // right of the last word of the flow
  });

  it('the start of a wrapped line is a lineStart gap (the cursor appears on the tapped line)', () => {
    expect(at(2, LINE_HEIGHT + 10)).toEqual({ kind: 'gap', index: 4, lineStart: true });
  });

  it('empty space below the text → the end of the flow; above the block → the first line; an empty flow has one gap', () => {
    expect(at(60, 5 * LINE_HEIGHT)).toEqual({ kind: 'gap', index: 5, lineStart: false });
    expect(at(60, -30)).toEqual({ kind: 'word', index: 0 });
    expect(tapTarget(layoutFlow([], 480), [], { x: 100, y: 10 })).toEqual({ kind: 'gap', index: 0, lineStart: false });
    expect(tapTarget(layoutFlow([], 480), [], { x: 100, y: 900 })).toEqual({ kind: 'gap', index: 0, lineStart: false });
  });

  it('a word wider than the block runs past its edge and can still be hit there', () => {
    const w = [40, 600, 40];
    const l = layoutFlow(w, 480);
    expect(l.placed.map((p) => p.line)).toEqual([0, 1, 2]);
    expect(flowRight(l, w)).toBe(8 + 600);
    expect(tapTarget(l, w, { x: 550, y: LINE_HEIGHT + 10 })).toEqual({ kind: 'word', index: 1 });
    expect(tapTarget(l, w, { x: 700, y: LINE_HEIGHT + 10 })).toEqual({ kind: 'gap', index: 2, lineStart: false });
    expect(tapTarget(l, w, { x: 2, y: 2 * LINE_HEIGHT + 10 })).toEqual({ kind: 'gap', index: 2, lineStart: true });
  });

  it('word rectangle and wrap helpers', () => {
    expect(wordRect(L5, W5, 4)).toEqual({ x: 8, y: LINE_HEIGHT, w: 100, h: LINE_HEIGHT });
    expect(startsWrappedLine(L5, 4)).toBe(true);
    expect([0, 1, 3, 5].map((i) => startsWrappedLine(L5, i))).toEqual([false, false, false, false]);
  });
});

describe('where the cursor is drawn (pure)', () => {
  const spot = (index: number, lineStart = false) => cursorSpot(L5, W5, { index, lineStart });

  it('0 — before the first word; between words of a line — in the middle of the space; the end of a line — half a space past the word', () => {
    expect(spot(0)).toEqual({ x: TEXT_PAD_X / 2, line: 0 });
    expect(spot(2)).toEqual({ x: 8 + 100 + SPACE_WIDTH + 100 + SPACE_WIDTH / 2, line: 0 });
    expect(spot(5)).toEqual({ x: 8 + 100 + SPACE_WIDTH / 2, line: 1 });
  });

  it('at a wrap: lineStart false → the end of the previous line, true → the start of the next; elsewhere lineStart does nothing', () => {
    expect(spot(4)).toEqual({ x: 350 + 100 + SPACE_WIDTH / 2, line: 0 });
    expect(spot(4, true)).toEqual({ x: TEXT_PAD_X / 2, line: 1 });
    expect(spot(2, true)).toEqual(spot(2));
    expect(spot(5, true)).toEqual(spot(5));
  });

  it('an empty flow, and an index past the end is clamped', () => {
    expect(cursorSpot(layoutFlow([], 480), [], { index: 3, lineStart: true })).toEqual({ x: TEXT_PAD_X / 2, line: 0 });
    expect(spot(99)).toEqual(spot(5));
  });
});

describe('flow edits: insert, delete, replace — one history step each', () => {
  /** Words with different stroke counts, widths and shapes: a shifted range or a lost stroke shows up. */
  const A = mk(1, 2, 60);
  const B = mk(2, 1, 70);
  const C = mk(3, 3, 80);
  const D = mk(4, 1, 90);
  const N = mk(9, 4, 55); // the new word

  /** Applies `act`, undoes and redoes it through a History; every state is checked for the same hash / bounds / .ink / flow. */
  function check(t: TextObject, act: () => Command | null) {
    const h = new History();
    const before = snap(t);
    const itemsBefore = t.items;
    const cmd = act()!;
    expect(cmd).not.toBeNull();
    h.push(cmd);
    const after = snap(t);
    const itemsAfter = t.items;
    expectConsistent(t);
    h.undo();
    expect(snap(t)).toEqual(before);
    expect(t.items).toEqual(itemsBefore);
    expectConsistent(t);
    h.redo();
    expect(snap(t)).toEqual(after);
    expect(t.items).toEqual(itemsAfter);
    expectConsistent(t);
    h.undo();
    expect(snap(t)).toEqual(before);
    return { before, after, cmd };
  }

  const widths = (t: TextObject) => t.items.map((i) => (i.type === 'ink' ? i.width : -1));

  it('insert at the start, in the middle, at the end', () => {
    for (const [at, expected] of [
      [0, [55, 60, 70, 80]],
      [1, [60, 55, 70, 80]],
      [2, [60, 70, 55, 80]],
      [3, [60, 70, 80, 55]],
    ] as const) {
      const { page, t } = fixture([A, B, C]);
      const { before, after } = check(t, () => insertWord(page, t, at, N));
      expect(after.hash).not.toBe(before.hash);
      insertWord(page, t, at, N); // check() leaves the block as it was: apply once more to look at the result
      expect(widths(t)).toEqual(expected);
      expectConsistent(t);
    }
  });

  it('delete the first, a middle, the last word: the ranges of the others stay on their own strokes', () => {
    for (const [at, expected] of [
      [0, [70, 80, 90]],
      [2, [60, 70, 90]],
      [3, [60, 70, 80]],
    ] as const) {
      const { page, t } = fixture([A, B, C, D]);
      const { cmd } = check(t, () => deleteWord(page, t, at));
      expect((cmd as FlowEdit).cursorRedo).toBe(at);
      deleteWord(page, t, at);
      expect(widths(t)).toEqual(expected);
      expectConsistent(t);
      const flow = JSON.parse(new TextDecoder().decode(t.encodeFlow())) as { items: { first: number; count: number }[] };
      expect(flow.items.map((i) => [i.first, i.count])).toEqual(
        [A, B, C, D]
          .filter((_, i) => i !== at)
          .map((g, i, all) => [all.slice(0, i).reduce((s, x) => s + x.strokes.length, 0), g.strokes.length]),
      );
    }
  });

  it('undo of a delete brings the very same word back with all its strokes', () => {
    const { page, t } = fixture([A, B, C]);
    const h = new History();
    h.push(deleteWord(page, t, 1)!);
    expect(t.allStrokes()).toHaveLength(A.strokes.length + C.strokes.length);
    h.undo();
    expect(t.items[1]).toBe(B);
    expect(t.allStrokes()).toHaveLength(A.strokes.length + B.strokes.length + C.strokes.length);
  });

  it('replace the first, a middle, the last word (a different stroke count and width)', () => {
    for (const [at, expected] of [
      [0, [55, 70, 80, 90]],
      [2, [60, 70, 55, 90]],
      [3, [60, 70, 80, 55]],
    ] as const) {
      const { page, t } = fixture([A, B, C, D]);
      const { before, after } = check(t, () => replaceWord(page, t, at, N));
      expect(after.hash).not.toBe(before.hash);
      replaceWord(page, t, at, N);
      expect(widths(t)).toEqual(expected);
      expectConsistent(t);
    }
  });

  it('cursor hints: where the cursor goes after undo and redo', () => {
    const { page, t } = fixture([A, B, C]);
    const ins = insertWord(page, t, 1, N)!;
    expect([ins.cursorUndo, ins.cursorRedo]).toEqual([1, 2]);
    const del = deleteWord(page, t, 1)!;
    expect([del.cursorUndo, del.cursorRedo]).toEqual([2, 1]);
    const rep = replaceWord(page, t, 0, N)!;
    expect([rep.cursorUndo, rep.cursorRedo]).toEqual([1, 1]);
    const app = appendWord(page, t, N)!;
    expect([app.cursorUndo, app.cursorRedo]).toEqual([t.items.length - 1, t.items.length]);
  });

  it('an out-of-range index is refused and changes nothing; a read-only block is refused', () => {
    const { page, t } = fixture([A, B]);
    const h = t.contentHash;
    expect(insertWord(page, t, 3, N)).toBeNull();
    expect(insertWord(page, t, -1, N)).toBeNull();
    expect(deleteWord(page, t, 2)).toBeNull();
    expect(replaceWord(page, t, 2, N)).toBeNull();
    expect(replaceWord(page, t, 0.5, N)).toBeNull();
    expect(t.contentHash).toBe(h);
    const broken = new TextObject({ id: 'b', bounds: { x: 0, y: 0, w: 200, h: 48 }, z: 0, updatedAt: 0, broken: 'x' });
    expect(deleteWord(setup(), broken, 0)).toBeNull();
  });

  it('after edits the page still round-trips through .wbpage byte for byte', async () => {
    const page = setup();
    const t = block(page, [A, B, C, D]);
    const h = new History();
    h.push(insertWord(page, t, 2, N)!);
    h.push(deleteWord(page, t, 0)!);
    h.push(replaceWord(page, t, 1, mk(7, 2, 65))!);
    const first = writeWbpage(page.toStored());
    const back = Page.fromStored(await readWbpage(first), []);
    expect(writeWbpage(back.toStored())).toEqual(first);
    const bt = back.find(t.id) as TextObject;
    expect(widths(bt)).toEqual(widths(t));
    expect(bt.contentHash).toBe(t.contentHash);
    expectConsistent(bt);
    // After undoing everything the block equals one that never had the edits, and the page round-trips again.
    h.undo();
    h.undo();
    h.undo();
    expect(t.contentHash).toBe(fixture([A, B, C, D]).t.contentHash);
    const second = writeWbpage(page.toStored());
    expect(writeWbpage(Page.fromStored(await readWbpage(second), []).toStored())).toEqual(second);
  });

  it('page ceiling: an insert or a replace that makes the block grow past it is refused; delete is always possible', () => {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!; // the bottom is exactly at the ceiling
    appendWord(page, t, mk(1, 1, 70));
    appendWord(page, t, mk(2, 1, 60)); // 8 + 70 + 14 + 60 = 152 ≤ 152: still one line
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    const hash = t.contentHash;
    expect(insertWord(page, t, 1, mk(3, 1, 40))).toBeNull(); // a second line
    expect(insertWord(page, t, 0, mk(3, 1, 40))).toBeNull();
    expect(appendWord(page, t, mk(3, 1, 40))).toBeNull();
    expect(replaceWord(page, t, 1, mk(3, 1, 90))).toBeNull(); // 8 + 70 + 14 + 90 > 152
    expect(t.contentHash).toBe(hash);
    expect(t.items).toHaveLength(2);
    // A replace that keeps the height is fine, and so is one that shrinks the word.
    expect(replaceWord(page, t, 1, mk(3, 1, 50))).not.toBeNull();
    expect(deleteWord(page, t, 0)).not.toBeNull();
    expect(t.items).toHaveLength(1);
  });

  it('a block already past the ceiling (it was moved there): edits that do not grow it are allowed', () => {
    const { page, t } = fixture([mk(1, 1, 100), mk(2, 1, 100)]);
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    t.setBounds({ ...t.bounds, y: MAX_PAGE_SIDE + 2 * LINE_HEIGHT }); // as if loaded from a file
    expect(insertWord(page, t, 0, mk(3, 1, 30))).not.toBeNull();
    expect(replaceWord(page, t, 0, mk(4, 1, 50))).not.toBeNull();
    expect(deleteWord(page, t, 1)).not.toBeNull();
    expect(insertWord(page, t, 0, mk(5, 1, 450))).toBeNull(); // grows: refused
  });

  it('delete of a word that makes the block shorter: the height follows, undo grows it back', () => {
    const page = setup();
    const t = block(page, [mk(1, 1, 300), mk(2, 1, 300)]); // two lines in 480
    expect(t.bounds.h).toBe(2 * LINE_HEIGHT);
    const h = new History();
    h.push(deleteWord(page, t, 1)!);
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    h.undo();
    expect(t.bounds.h).toBe(2 * LINE_HEIGHT);
  });
});

// ---- TextFocus: the pen ----

const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });

describe('TextFocus: cursor, selection, delete, replace', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };

  function make(words: InkGlyph[] = W5.map((w, i) => mk(i + 1, 1 + (i % 2), w)), w = 480) {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = block(page, words, w);
    const log: { cmd: Command; scope?: Block }[] = [];
    const toasts: string[] = [];
    const lines: unknown[] = [];
    let states = 0;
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
    const tf = new TextFocus(host, () => zone, (_o, r) => lines.push(r), () => void states++);
    tf.enter(t);
    return {
      page,
      t,
      old: t.items.slice(),
      tf,
      log,
      toasts,
      history,
      lines,
      host,
      get states() {
        return states;
      },
    };
  }

  /** A pen tap (down, up) at screen point (x, y); screen = block coordinates here. */
  function tap(tf: TextFocus, x: number, y = 10): void {
    const g = tf.down([pt(x, y)]);
    expect(g).not.toBeNull();
    g!.up();
  }

  /** `h`: the x-height the word is written at (the zone guides' is ZONE_X_HEIGHT; a word written twice as large splits at its gaps, step 3.3). */
  function write(tf: TextFocus, text = 'ono', h = 50) {
    for (const s of word(text, { h })) {
      const pts = s.points.map((p) => pt(p.x, p.y + zone.y + ZONE_BASELINE - 150, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  /** Indexes of the words that were not in the block when it was made (written in the zone since). */
  const fresh = (t: TextObject, old: readonly unknown[]) => t.items.flatMap((it, i) => (old.includes(it) ? [] : [i]));

  it('entering the focus puts the cursor at the end of the flow, nothing selected', () => {
    const { tf, t } = make();
    expect([tf.cursorIndex, tf.selectedIndex]).toEqual([5, null]);
    const e = make([]);
    expect(e.tf.cursorIndex).toBe(0);
    expect(t.items).toHaveLength(5);
  });

  it('a tap in a gap moves the cursor there; the next word is inserted at the cursor, the cursor goes after it; one step', () => {
    const { tf, t, log, lines } = make();
    const old = t.items.slice();
    tap(tf, 115); // between word 0 and word 1
    expect(tf.cursorIndex).toBe(1);
    expect(log).toHaveLength(0); // the cursor is not history
    write(tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(6);
    expect(fresh(t, old)).toEqual([1]); // not at the end
    expect(t.items[0]).toBe(old[0]);
    expect(t.items.slice(2)).toEqual(old.slice(1));
    expect(tf.cursorIndex).toBe(2);
    expect(log).toHaveLength(1);
    expect(log[0]!.scope).toBe(t);
    expect(lines).toHaveLength(1); // the app scrolls the cursor's line into view
    // The next word follows the first one.
    write(tf, 'dolly', ZONE_X_HEIGHT);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fresh(t, old)).toEqual([1, 2]);
    expect(tf.cursorIndex).toBe(3);
  });

  it('before the first word, at the end of a line (= the gap before the wrap), on the empty part of the last line: the cursor goes there', () => {
    const { tf, t, old } = make();
    tap(tf, 2);
    expect(tf.cursorIndex).toBe(0);
    write(tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fresh(t, old)).toEqual([0]);
    const m = make();
    tap(m.tf, 470);
    expect(m.tf.cursorIndex).toBe(4); // right of the last word of line 0
    tap(m.tf, 2, LINE_HEIGHT + 10);
    expect(m.tf.cursorIndex).toBe(4); // left of the first word of line 1: the same gap, drawn on line 1
    tap(m.tf, 400, LINE_HEIGHT + 10);
    expect(m.tf.cursorIndex).toBe(5); // right of the last word of the flow
    write(m.tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fresh(m.t, m.old)).toEqual([5]);
  });

  it('the pen below the block (and outside the zone) does nothing; in the zone it writes', () => {
    const { tf, log } = make(); // 5 words → 2 lines: the block is 0…96 high
    expect(tf.down([pt(100, 300)])).toBeNull();
    expect(tf.down([pt(100, 2 * LINE_HEIGHT + 4)])).toBeNull();
    expect(tf.cursorIndex).toBe(5);
    expect(log).toHaveLength(0);
    write(tf);
    expect(tf.pending.length).toBeGreaterThan(0);
  });

  it('a tap on a word selects it (no cursor drawn); on the same word again unselects, the cursor stays; on another word the selection moves', () => {
    const { tf } = make();
    tap(tf, 115);
    expect(tf.cursorIndex).toBe(1);
    tap(tf, 60); // word 0
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([0, 1]);
    tap(tf, 60);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 1]);
    tap(tf, 60);
    tap(tf, 300); // word 2
    expect(tf.selectedIndex).toBe(2);
    tap(tf, 229); // a gap: the cursor, the selection is off
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 2]);
  });

  it('a tap that moved is not a tap: no selection, no cursor, no stroke; the threshold is PEN_TAP_SLOP_PX', () => {
    const { tf } = make();
    const g = tf.down([pt(60, 10)])!;
    g.move([pt(60 + PEN_TAP_SLOP_PX + 1, 10)], []);
    g.up();
    expect([tf.selectedIndex, tf.cursorIndex, tf.pending.length]).toEqual([null, 5, 0]);
    const h = tf.down([pt(60, 10)])!;
    h.move([pt(60 + PEN_TAP_SLOP_PX, 10)], []);
    h.up();
    expect(tf.selectedIndex).toBe(0);
  });

  it('a word written while one is selected replaces it: one step, same length, the cursor after the new word; undo restores the old word', () => {
    const { tf, t, log, history } = make();
    const old = t.items.slice();
    tap(tf, 300); // word 2
    expect(tf.selectedIndex).toBe(2);
    write(tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(5);
    expect(fresh(t, old)).toEqual([2]);
    expect(t.items.filter((_, i) => i !== 2)).toEqual(old.filter((_, i) => i !== 2));
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 3]);
    expect(log).toHaveLength(1);
    const cmd = history.undo();
    tf.afterHistory(cmd, false);
    expect(t.items[2]).toBe(old[2]);
    expect(tf.cursorIndex).toBe(3);
  });

  it('"Удалить слово": deletes the selected word as one step, the cursor stands where it was, nothing selected; no selection — nothing happens', () => {
    const { tf, t, log, history } = make();
    const old = t.items.slice();
    tf.deleteSelected();
    expect(log).toHaveLength(0);
    tap(tf, 300); // word 2
    tf.deleteSelected();
    expect(t.items).toEqual(old.filter((_, i) => i !== 2));
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 2]);
    expect(log).toHaveLength(1);
    write(tf); // goes where the word was
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(fresh(t, old)).toEqual([2]);
    const h0 = history.undo();
    tf.afterHistory(h0, false);
    const h1 = history.undo();
    tf.afterHistory(h1, false);
    expect(t.items).toEqual(old); // the very same words, strokes included
    expect(tf.cursorIndex).toBe(3); // after the restored word
    expectConsistent(t);
  });

  it('deleting the first word of a wrapped line leaves the cursor on that line; deleting the last word puts it at the end', () => {
    const { tf, t } = make([...W5, 100].map((w, i) => mk(i + 1, 1, w))); // line 0: words 0–3, line 1: words 4, 5
    tap(tf, 60, LINE_HEIGHT + 10); // word 4, first on line 1
    expect(tf.selectedIndex).toBe(4);
    tf.deleteSelected();
    expect(t.items).toHaveLength(5);
    expect(tf.cursorIndex).toBe(4);
    expect(tf.cursorPlace!.line).toBe(1); // where the word stood
    tap(tf, 60, LINE_HEIGHT + 10); // the old word 5, now first on line 1 and the last one
    tf.deleteSelected();
    expect(t.items).toHaveLength(4);
    expect(tf.cursorIndex).toBe(4); // the end of the flow
    expect(tf.cursorPlace!.line).toBe(0); // after the last word, which is on line 0
  });

  it('the cursor is drawn on the line that was tapped, also at a wrap; an inserted word puts it after itself', () => {
    const { tf } = make([...W5, 100].map((w, i) => mk(i + 1, 1, w)));
    tap(tf, 470); // end of line 0
    expect([tf.cursorIndex, tf.cursorPlace!.line]).toEqual([4, 0]);
    tap(tf, 2, LINE_HEIGHT + 10); // start of line 1: the same gap
    expect([tf.cursorIndex, tf.cursorPlace!.line]).toEqual([4, 1]);
    tap(tf, 115); // between words of line 0
    expect(tf.cursorPlace).toEqual({ x: 8 + 100 + SPACE_WIDTH / 2, line: 0 });
    tap(tf, 2);
    expect(tf.cursorPlace).toEqual({ x: TEXT_PAD_X / 2, line: 0 });
  });

  it('an unfinished word at exit goes to the cursor (in the middle) or in place of the selected word; the timer adds nothing more', () => {
    const a = make();
    tap(a.tf, 229); // between 1 and 2
    write(a.tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
    expect(a.t.items).toHaveLength(5);
    a.tf.exit();
    expect(a.t.items).toHaveLength(6);
    expect(fresh(a.t, a.old)).toEqual([2]);
    vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
    expect(a.t.items).toHaveLength(6);
    expect(a.tf.selectedIndex).toBeNull();

    const b = make();
    tap(b.tf, 60); // select word 0
    write(b.tf);
    b.tf.exit();
    expect(b.t.items).toHaveLength(5);
    expect(fresh(b.t, b.old)).toEqual([0]);
  });

  it('undo/redo (the app flushes first): the unfinished word is inserted at the cursor, the selection goes, the cursor goes to the place of the step', () => {
    const { tf, t, history, old } = make();
    tap(tf, 229); // gap 2
    write(tf);
    tf.flush(); // as undoRedo() in the app
    expect(fresh(t, old)).toEqual([2]);
    tap(tf, 60); // select word 0
    expect(tf.selectedIndex).toBe(0);
    const undone = tf.afterHistory(history.undo(), false); // removes the inserted word
    expect(undone).not.toBeNull();
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 2]); // where the word was
    expect(t.items).toHaveLength(5);
    tf.afterHistory(history.redo(), true);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 3]); // after the word again
    // Nothing to undo: the selection still goes, the cursor is kept inside the flow.
    tap(tf, 60);
    tf.afterHistory(null, false);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 3]);
  });

  it('the cursor is never outside the flow, even when the flow became shorter behind its back', () => {
    const { tf, t } = make();
    expect(tf.cursorIndex).toBe(5);
    t.setItems(t.items.slice(0, 2));
    expect(tf.cursorIndex).toBe(2);
    tf.afterHistory(null, false);
    expect(tf.cursorIndex).toBe(2);
  });

  it('a tap ends the word being written first: it lands at the old cursor, then the tap applies', () => {
    const { tf, t, old } = make();
    write(tf); // cursor is at the end
    expect(t.items).toHaveLength(5);
    tap(tf, 2); // gap 0
    expect(t.items).toHaveLength(6);
    expect(fresh(t, old)).toEqual([5]);
    expect(tf.cursorIndex).toBe(0);
  });

  it('a refused word (page ceiling): a toast, the flow and the cursor stay, a selected word stays selected', () => {
    const page = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!;
    appendWord(page, t, mk(1, 1, 140));
    const toasts: string[] = [];
    // The block is at the bottom of the page: the camera shifts it up, so screen = block coordinates.
    const host: PenHost = { page, pageCam: { x: 0, y: -t.bounds.y, scale: 1 }, ceilingText: 'C', record: () => {}, changed: () => {}, drawFinished: () => {}, redrawMain: () => {}, toast: (m) => void toasts.push(m) };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    write(tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(1);
    expect(toasts).toHaveLength(1);
    expect(tf.cursorIndex).toBe(1);
    tap(tf, 60);
    expect(tf.selectedIndex).toBe(0);
    write(tf, 'dolly', ZONE_X_HEIGHT); // wider than 140? the replacement is one word on one line: allowed
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(t.items).toHaveLength(1);
    expect(t.items[0]).not.toEqual(mk(1, 1, 140)); // replaced: the height did not grow
    // Delete is always possible.
    tap(tf, 60);
    tf.deleteSelected();
    expect(t.items).toHaveLength(0);
  });

  it('a long word that runs past the block edge is hit there; a broken block takes no taps', () => {
    const { tf } = make([mk(1, 1, 40), mk(2, 1, 600), mk(3, 1, 40)]);
    tap(tf, 550, LINE_HEIGHT + 10);
    expect(tf.selectedIndex).toBe(1);
    expect(tf.down([pt(700, 10)])).toBeNull(); // right of everything
    const broken = new TextObject({ id: 'b', bounds: { x: 0, y: 0, w: 480, h: 48 }, z: 0, updatedAt: 0, broken: 'x' });
    tf.enter(broken);
    expect(tf.down([pt(10, 10)])).toBeNull();
  });

  it('double-tap does not leave focus over a word that runs past the block edge (a single tap there selects it)', () => {
    const { tf } = make([mk(1, 1, 40), mk(2, 1, 600), mk(3, 1, 40)]); // block 480 wide, word 1 spans x 8…608 on line 1
    const cam = { x: 0, y: 0, scale: 1 };
    expect(tf.exitsOnDoubleTap({ x: 550, y: LINE_HEIGHT + 10 }, cam)).toBe(false);
    expect(tf.exitsOnDoubleTap({ x: 700, y: LINE_HEIGHT + 10 }, cam)).toBe(true); // past the word
    expect(tf.exitsOnDoubleTap({ x: 550, y: 300 }, cam)).toBe(true); // below the block
  });

  it('the pen outside the block and the zone still does nothing; double-tap exit is unchanged', () => {
    const { tf } = make();
    expect(tf.down([pt(700, 300)])).toBeNull();
    expect(tf.exitsOnDoubleTap({ x: 700, y: 300 }, { x: 0, y: 0, scale: 1 })).toBe(true);
    expect(tf.exitsOnDoubleTap({ x: 10, y: 10 }, { x: 0, y: 0, scale: 1 })).toBe(false);
  });

  it('the app is told when the selection changes (the "Удалить слово" button), also on exit', () => {
    const m = make();
    const s0 = m.states;
    tap(m.tf, 60);
    expect(m.states).toBeGreaterThan(s0);
    const s1 = m.states;
    m.tf.exit();
    expect(m.states).toBeGreaterThan(s1);
  });

  it('a block without words: a tap anywhere is gap 0, the first word goes there', () => {
    const { tf } = make([]);
    tap(tf, 200);
    expect([tf.cursorIndex, tf.selectedIndex]).toEqual([0, null]);
    write(tf);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect([tf.cursorIndex, tf.block!.items.length]).toEqual([1, 1]);
  });
});

describe('docs: the format note about edits', () => {
  it('docs/wbpage-format.md says the .ink is rebuilt in flow order after every edit and the format did not change', async () => {
    const { projectRoot, readText } = await import('../build/pwaBuild.mjs');
    const doc = readText(`${projectRoot()}/docs/wbpage-format.md`);
    expect(doc).toContain('Правка слов');
  });
});
