// Step 3.5: typing a word with the keyboard into the cursor of a text block (Р-5.4 author's
// decisions of 27.11.2026, Р-6.3, Р-7.1, М-11, М-13). The word being typed is a draft; it
// becomes ONE step of the history when it is finished. The keyboard field is read as a whole
// value (predictions, composition). Widths of typed words come from an injected measure.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { readWbpage, writeWbpage } from '../src/format/wbpage';
import { appendWord } from '../src/model/edits';
import { encodeFlow, parseFlow } from '../src/model/flowFormat';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { History, type Command } from '../src/model/history';
import { Page } from '../src/model/page';
import {
  LINE_HEIGHT,
  SPACE_WIDTH,
  TEXT_FONT_SIZE,
  TEXT_PAD_X,
  X_HEIGHT,
  approxTextWidth,
  typedWord,
  type FlowItem,
  type InkGlyph,
  type MeasureText,
} from '../src/model/textFlow';
import { TextObject } from '../src/model/textObject';
import { WORD_PAUSE_MS } from '../src/model/wordPause';
import { FIELD_ATTRS } from '../src/app/keyboardInput';
import type { PenHost } from '../src/app/penTools';
import { TextFocus } from '../src/app/textFocus';
import { dropLastLetter } from '../src/app/textTyping';
import { FIELD_SENTINEL, FieldMirror, keyboardHeight } from '../src/app/typingField';
import { PAGE_SCALE } from '../src/view/camera';
import { TEXT_FOCUS_MARGIN, ZONE_BASELINE, ZONE_H, revealEnd, scrollText, textFocusFrame } from '../src/view/layout';
import { word } from './helpers/handwriting';

const S = FIELD_SENTINEL;
/** A deterministic metric: 10 page units per letter. Not what approxTextWidth says (13.2 per letter). */
const m: MeasureText = (text) => 10 * Array.from(text).length;

/** A handwritten word of one stroke and an exact width; `tag` makes every word different. */
function ink(tag: number, width = 100): InkGlyph {
  const strokes: Stroke[] = [
    {
      tool: 0,
      color: 0x1d1d1fff,
      width: 2,
      quantStep: 1 / 128,
      points: [
        { x: 0, y: -tag, pressure: 128 / 255, t: 0 },
        { x: width, y: 0, pressure: 128 / 255, t: 8 },
      ],
    },
  ];
  return { type: 'ink', width, strokes };
}

function newPage(measure: MeasureText = m): Page {
  let t = 1000;
  let n = 0;
  return new Page({ pageId: 'p', projectId: 'pr', title: 't', measure }, () => (t += 1), () => `id${n++}`);
}

const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 128 / 255, t, pointerType: 'pen' });
const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };

/** Five handwritten words of width 100 in a block 480 wide: words 0-3 on line 0 at x = 8, 122, 236, 350; word 4 wraps. */
const five = () => [1, 2, 3, 4, 5].map((i) => ink(i));

function make(items: FlowItem[] = five(), w = 480) {
  const page = newPage();
  page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
  const t = page.addText({ x: 0, y: 0 }, w)!;
  t.setItems(items);
  const log: Command[] = [];
  const toasts: string[] = [];
  const reveals: unknown[] = [];
  const history = new History();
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
    toast: (msg) => void toasts.push(msg),
  };
  // As in the app: whenever the focus tells that its state changed, the field follows the typed word.
  const field = { value: S };
  let mirror!: FieldMirror;
  const tf = new TextFocus(host, () => zone, (_o, r) => reveals.push(r), () => mirror?.sync());
  mirror = new FieldMirror(field, tf);
  tf.enter(t);
  return {
    page,
    t,
    old: t.items.slice(),
    tf,
    log,
    toasts,
    reveals,
    history,
    field,
    mirror,
    /** Letters one by one, as a hardware keyboard does. */
    keys(s: string) {
      for (const ch of s) {
        field.value += ch;
        mirror.input();
      }
    },
    /** Backspace as the keyboard does it: the last character of the field goes. */
    back() {
      field.value = field.value.slice(0, -1);
      mirror.input();
    },
    /** The app's undo: the word being typed ends first, then one step is undone. */
    undo() {
      tf.flush();
      return tf.afterHistory(history.undo(), false);
    },
    redo() {
      tf.flush();
      return tf.afterHistory(history.redo(), true);
    },
    tap(x: number, y = 10) {
      const g = tf.down([pt(x, y)]);
      expect(g).not.toBeNull();
      g!.up();
    },
  };
}

const texts = (t: TextObject) => t.items.map((it) => (it.type === 'text' ? it.text : '#'));
const shown = (t: TextObject) => t.displayItems.map((it) => (it.type === 'text' ? it.text : '#'));

describe('the word being typed', () => {
  it('is drawn in the flow at the cursor, the cursor after it, but it is not content: no history, no bytes, no hash, no fragment', () => {
    const { t, tf, log } = make();
    const hash = t.contentHash;
    const flow = t.encodeFlow();
    const record = t.record();
    tf.type('abc');
    expect(shown(t)).toEqual(['#', '#', '#', '#', '#', 'abc']);
    expect(t.items).toHaveLength(5);
    expect(texts(t)).toEqual(['#', '#', '#', '#', '#']);
    expect(t.widthsOf().at(-1)).toBe(30); // by the injected measure
    expect(t.layout.placed.at(-1)).toEqual({ x: TEXT_PAD_X + 100 + SPACE_WIDTH, line: 1 }); // after word 4, which wrapped
    expect(tf.cursorPlace).toEqual({ x: TEXT_PAD_X + 100 + SPACE_WIDTH + 30 + SPACE_WIDTH / 2, line: 1 });
    expect(log).toHaveLength(0);
    expect(t.contentHash).toBe(hash);
    expect(t.encodeFlow()).toEqual(flow);
    expect(t.record()).toEqual(record); // the saved record does not follow the draft
    expect(t.indexFragments()).toEqual([]);
  });

  it('the block grows with the draft (lines), the saved record keeps the committed height', () => {
    const { t, tf } = make([ink(1, 300)]);
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    tf.type('abcdefghijklmnop'); // 160 wide: does not fit the rest of line 0 (8 + 300 + 14 + 160 > 472)
    expect(t.bounds.h).toBe(2 * LINE_HEIGHT);
    expect(t.committedBounds.h).toBe(LINE_HEIGHT);
    expect(t.record().bounds.h).toBe(LINE_HEIGHT);
    tf.type('');
    expect(t.bounds.h).toBe(LINE_HEIGHT);
  });

  it('a space finishes it: a TextWord at the cursor as ONE step, the cursor after it, the field empty again', () => {
    const { t, tf, log, keys, field } = make();
    keys('hello');
    expect(log).toHaveLength(0);
    keys(' ');
    expect(t.items).toHaveLength(6);
    expect(t.items[5]).toEqual(typedWord('hello'));
    expect(log).toHaveLength(1);
    expect(tf.cursorIndex).toBe(6);
    expect(tf.typedText).toBe('');
    expect(field.value).toBe(S);
    expect(t.displayItems).toBe(t.items); // no draft any more
  });

  it('a second space with no letters does nothing; so does a space at the start', () => {
    const { t, log, keys, field } = make();
    keys('  ');
    expect(log).toHaveLength(0);
    keys('ab  ');
    expect(log).toHaveLength(1);
    keys('   ');
    expect(log).toHaveLength(1);
    expect(t.items).toHaveLength(6);
    expect(field.value).toBe(S);
  });

  it('Enter finishes like a space (there are no paragraphs); an empty word is no step', () => {
    const { t, tf, log, keys } = make();
    keys('ab');
    tf.finishTyping();
    expect(texts(t).at(-1)).toBe('ab');
    expect(log).toHaveLength(1);
    tf.finishTyping();
    expect(log).toHaveLength(1);
  });

  it('letters are not history steps one by one: five letters and a space are ONE step', () => {
    const { t, keys, log, history } = make();
    keys('hello');
    expect(log).toHaveLength(0);
    expect(history.sizes.undo).toBe(0);
    keys(' ');
    keys('world ');
    expect(log).toHaveLength(2);
    expect(history.sizes.undo).toBe(2);
    expect(texts(t).slice(5)).toEqual(['hello', 'world']);
  });

  it('goes to the cursor: between handwritten words, at the start, at the end', () => {
    const a = make();
    a.tap(115); // gap 1
    a.keys('mid ');
    expect(texts(a.t)).toEqual(['#', 'mid', '#', '#', '#', '#']);
    expect(a.t.items[0]).toBe(a.old[0]);
    expect(a.t.items[2]).toBe(a.old[1]);
    expect(a.tf.cursorIndex).toBe(2);
    a.keys('two ');
    expect(texts(a.t)).toEqual(['#', 'mid', 'two', '#', '#', '#', '#']);

    const b = make();
    b.tap(2); // gap 0
    b.keys('first ');
    expect(texts(b.t)).toEqual(['first', '#', '#', '#', '#', '#']);

    const c = make();
    c.keys('last ');
    expect(texts(c.t)).toEqual(['#', '#', '#', '#', '#', 'last']);

    const e = make([]);
    e.keys('only ');
    expect(texts(e.t)).toEqual(['only']);
  });

  it('is part of the flow with typed neighbours too: words typed one after another keep their order', () => {
    const { t, keys } = make([]);
    keys('один два три ');
    expect(texts(t)).toEqual(['один', 'два', 'три']);
  });

  it('punctuation belongs to the word; any whitespace (tab, no-break space, line break) ends it', () => {
    const { t, tf } = make([]);
    tf.type('Привет, мир!\tи\nещё ');
    expect(texts(t)).toEqual(['Привет,', 'мир!', 'и', 'ещё']);
  });

  it('a pen tap finishes it at the OLD cursor, then moves the cursor', () => {
    const { t, tf, log, tap, keys } = make();
    keys('ab');
    tap(115); // gap 1
    expect(texts(t).at(-1)).toBe('ab');
    expect(log).toHaveLength(1);
    expect(tf.cursorIndex).toBe(1);
    expect(tf.typedText).toBe('');
  });

  it('a pen tap on a word finishes it and selects the word', () => {
    const { t, tf, tap, keys } = make();
    keys('ab');
    tap(60); // word 0
    expect(texts(t).at(-1)).toBe('ab');
    expect(tf.selectedIndex).toBe(0);
  });

  it('leaving the focus finishes it (and so does the page change, which leaves the focus)', () => {
    const { t, tf, log, keys } = make();
    keys('ab');
    tf.exit();
    expect(texts(t).at(-1)).toBe('ab');
    expect(log).toHaveLength(1);
    expect(t.displayItems).toBe(t.items);
  });

  it('"Удалить слово" finishes it first', () => {
    const { t, tf, tap, keys, log } = make();
    tap(60);
    keys('xy'); // replaces the selected word when finished
    tf.deleteSelected();
    expect(texts(t)).toEqual(['xy', '#', '#', '#', '#']);
    expect(log).toHaveLength(1);
  });

  it('undo takes the whole word out, redo puts it back, the cursor follows; undo while typing finishes first', () => {
    const { t, tf, keys, undo, redo, log, field } = make();
    keys('one ');
    keys('two ');
    expect(log).toHaveLength(2);
    undo();
    expect(texts(t)).toEqual(['#', '#', '#', '#', '#', 'one']);
    expect(tf.cursorIndex).toBe(6); // where the removed word stood
    undo();
    expect(t.items).toHaveLength(5);
    expect(tf.cursorIndex).toBe(5);
    redo();
    expect(texts(t)).toEqual(['#', '#', '#', '#', '#', 'one']);
    expect(tf.cursorIndex).toBe(6);
    keys('thr'); // being typed
    undo(); // ends the word (one step), then undoes it
    expect(texts(t)).toEqual(['#', '#', '#', '#', '#', 'one']);
    expect(tf.typedText).toBe('');
    expect(field.value).toBe(S);
  });

  it('a selected word is replaced by the typed one as ONE step, shown in place meanwhile; undo gives the very same word back', () => {
    const { t, tf, old, log, tap, keys, undo, redo } = make();
    tap(300); // word 2
    expect(tf.selectedIndex).toBe(2);
    keys('xy');
    expect(shown(t)).toEqual(['#', '#', 'xy', '#', '#']);
    expect(t.items[2]).toBe(old[2]); // not replaced yet
    expect(log).toHaveLength(0);
    keys(' ');
    expect(texts(t)).toEqual(['#', '#', 'xy', '#', '#']);
    expect(log).toHaveLength(1);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 3]);
    undo();
    expect(t.items).toEqual(old);
    expect(t.items[2]).toBe(old[2]);
    redo();
    expect(texts(t)[2]).toBe('xy');
  });

  it('typing nothing with a word selected leaves the selection alone', () => {
    const { tf, tap, keys, log } = make();
    tap(300);
    keys(' ');
    expect(tf.selectedIndex).toBe(2);
    expect(log).toHaveLength(0);
  });

  it('the field follows the model: after a tap, undo, "Удалить слово" or leaving, the next letters start a new word', () => {
    const a = make();
    a.keys('ab');
    a.tap(115);
    expect(a.field.value).toBe(S);
    a.keys('c ');
    expect(texts(a.t)).toEqual(['#', 'c', '#', '#', '#', '#', 'ab']); // 'ab' went to the old cursor (the end), 'c' to the tapped gap

    const b = make();
    b.keys('ab');
    b.undo(); // finishes the word and undoes it
    expect(b.field.value).toBe(S);
    b.keys('c ');
    expect(texts(b.t).slice(5)).toEqual(['c']);

    const c = make();
    c.keys('ab');
    c.tf.exit();
    expect(c.field.value).toBe(S);
  });

  it('the app is told to keep the cursor line in view', () => {
    const { keys, reveals } = make();
    const n = reveals.length;
    keys('a');
    expect(reveals.length).toBeGreaterThan(n);
  });
});

describe('Backspace', () => {
  it('on a typed word before the cursor: it becomes the draft without its last letter, the whole edit is ONE step, undo gives the word as it was', () => {
    const { t, tf, keys, back, log, undo, redo } = make();
    keys('abc ');
    const orig = t.items[5]!;
    expect(log).toHaveLength(1);
    back(); // an empty field: the word before the cursor is reopened
    expect(shown(t).at(-1)).toBe('ab');
    expect(t.items[5]).toBe(orig);
    expect(log).toHaveLength(1);
    back(); // now the field holds letters: it is the field's business
    expect(shown(t).at(-1)).toBe('a');
    expect(tf.typedText).toBe('a');
    expect(log).toHaveLength(1);
    keys('z ');
    expect(texts(t).at(-1)).toBe('az');
    expect(t.items).toHaveLength(6);
    expect(log).toHaveLength(2); // one step for the whole edit
    undo();
    expect(t.items[5]).toBe(orig);
    redo();
    expect(texts(t).at(-1)).toBe('az');
    expect(tf.cursorIndex).toBe(6);
  });

  it('a word of one letter: Backspace deletes it at once, as one step, no draft is left; undo brings it back', () => {
    const { t, tf, keys, back, log, undo, field } = make();
    keys('a ');
    const orig = t.items[5]!;
    back();
    expect(t.items).toHaveLength(5); // gone from the content, not only from the flow
    expect(shown(t)).toHaveLength(5);
    expect(t.draft).toBeNull();
    expect(log).toHaveLength(2);
    expect(tf.cursorIndex).toBe(5);
    expect(field.value).toBe(S);
    undo();
    expect(t.items[5]).toBe(orig);
  });

  it('the last letter of a reopened word goes with Backspace: the word is deleted at once; letters typed after it start a new word', () => {
    const { t, keys, back, log } = make();
    keys('abc ');
    back(); // 'ab'
    back(); // 'a'
    expect(t.items).toHaveLength(6);
    expect(log).toHaveLength(1);
    back(); // ''
    expect(t.items).toHaveLength(5);
    expect(t.draft).toBeNull();
    expect(log).toHaveLength(2);
    keys('xyz ');
    expect(texts(t).at(-1)).toBe('xyz');
    expect(t.items).toHaveLength(6);
    expect(log).toHaveLength(3);
  });

  it('one press is one visible effect: [ink, "а"] - the first Backspace deletes "а" only, the second the ink word', () => {
    const { t, back, log } = make([ink(1), typedWord('а')]);
    back();
    expect(texts(t)).toEqual(['#']);
    expect(shown(t)).toEqual(['#']);
    expect(t.draft).toBeNull();
    expect(log).toHaveLength(1);
    back();
    expect(t.items).toHaveLength(0);
    expect(shown(t)).toHaveLength(0);
    expect(log).toHaveLength(2);
  });

  it('one press is one visible effect: ["до", "а"] - "а" goes, the next press reopens "до" as "д" (visible, underlined), the next deletes it', () => {
    const { t, tf, back, log, undo } = make([typedWord('до'), typedWord('а')]);
    back();
    expect(texts(t)).toEqual(['до']);
    expect(shown(t)).toEqual(['до']);
    expect(log).toHaveLength(1);
    back();
    expect(texts(t)).toEqual(['до']); // the content is untouched until the word is finished
    expect(shown(t)).toEqual(['д']); // but the author sees the word shortened
    expect(t.draft).toEqual({ kind: 'reopen', index: 0, text: 'д' });
    expect(tf.typedText).toBe('д');
    expect(log).toHaveLength(1);
    back();
    expect(t.items).toHaveLength(0);
    expect(shown(t)).toHaveLength(0);
    expect(t.draft).toBeNull();
    expect(log).toHaveLength(2);
    undo();
    undo();
    expect(texts(t)).toEqual(['до', 'а']);
  });

  it('a word being typed right now: Backspace erases its letter, nothing goes to the history; the press after it acts on the word before the cursor', () => {
    const { t, keys, back, log, old } = make();
    keys('a');
    back(); // the only letter: no word, and no step (it was never in the history)
    expect(shown(t)).toHaveLength(5);
    expect(log).toHaveLength(0);
    expect(t.items).toEqual(old);
    back(); // nothing is being typed: the handwritten word before the cursor
    expect(t.items).toHaveLength(4);
    expect(log).toHaveLength(1);
  });

  it('retyping the same letters after Backspace changes nothing and records nothing', () => {
    const { t, keys, back, log } = make();
    keys('abc ');
    const orig = t.items[5];
    back();
    keys('c ');
    expect(t.items[5]).toBe(orig);
    expect(log).toHaveLength(1);
  });

  it('on a handwritten word before the cursor: the whole word goes as one step (not a part of it); undo gives the very same word', () => {
    const { t, tf, old, log, back, undo } = make();
    back();
    expect(t.items).toHaveLength(4);
    expect(t.items).toEqual(old.slice(0, 4));
    t.items.forEach((it, i) => expect(it).toBe(old[i]));
    expect(log).toHaveLength(1);
    expect(tf.cursorIndex).toBe(4);
    undo();
    expect(t.items).toHaveLength(5);
    t.items.forEach((it, i) => expect(it).toBe(old[i]));
    expect(tf.cursorIndex).toBe(5);
  });

  it('in the middle: it is the word before the cursor that goes', () => {
    const { t, old, tap, back } = make();
    tap(229); // gap 2
    back();
    expect(t.items).toEqual([old[0], old[2], old[3], old[4]]);
  });

  it('with a word selected: the selected word goes, wherever the cursor was', () => {
    const { t, tf, old, tap, back, log } = make();
    tap(300); // word 2
    back();
    expect(t.items).toEqual([old[0], old[1], old[3], old[4]]);
    expect(log).toHaveLength(1);
    expect([tf.selectedIndex, tf.cursorIndex]).toEqual([null, 2]);
  });

  it('with a typed word selected: that word goes whole', () => {
    const { t, keys, tap, back } = make([ink(1), typedWord('xx'), ink(3)]);
    keys(' ');
    tap(8 + 100 + SPACE_WIDTH + 5); // the typed word
    back();
    expect(texts(t)).toEqual(['#', '#']);
  });

  it('at the start of the block: nothing', () => {
    const { t, old, tap, back, log, toasts } = make();
    tap(2); // gap 0
    back();
    expect(t.items).toEqual(old);
    expect(log).toHaveLength(0);
    expect(toasts).toHaveLength(0);
  });

  it('through a typed word and on into the handwritten one before it', () => {
    const { t, back, log, undo } = make([ink(1), typedWord('b')]);
    back(); // the one-letter word is deleted (one step) and nothing else
    expect(shown(t)).toEqual(['#']);
    expect(texts(t)).toEqual(['#']);
    expect(log).toHaveLength(1);
    back(); // the next press: the handwritten word before the cursor
    expect(t.items).toHaveLength(0);
    expect(log).toHaveLength(2);
    undo();
    undo();
    expect(texts(t)).toEqual(['#', 'b']);
  });

  it('a Backspace that deletes letters of the field does not touch the flow', () => {
    const { t, keys, back, log, old } = make();
    keys('abc');
    back();
    expect(shown(t).at(-1)).toBe('ab');
    expect(log).toHaveLength(0);
    expect(t.items).toEqual(old);
  });

  it('dropLastLetter takes a whole letter: an emoji, a letter with a combining mark', () => {
    expect(dropLastLetter('abc')).toBe('ab');
    expect(dropLastLetter('a')).toBe('');
    expect(dropLastLetter('')).toBe('');
    expect(dropLastLetter('a\u{1F44D}')).toBe('a');
    expect(dropLastLetter('aé')).toBe('a');
    expect(dropLastLetter('привет')).toBe('приве');
  });
});

describe('the keyboard field is read as a whole value', () => {
  it('a prediction or an autocorrection replaces the word: the new value wins', () => {
    const { t, keys, field, mirror, log } = make();
    keys('tehe');
    field.value = `${S}there `; // a tapped suggestion: the word replaced, a space added
    mirror.input();
    expect(texts(t).at(-1)).toBe('there');
    expect(log).toHaveLength(1);
    expect(field.value).toBe(S);
  });

  it('a replacement that is not finished yet changes the draft only', () => {
    const { t, keys, field, mirror, log } = make();
    keys('tehe');
    field.value = `${S}the`;
    mirror.input();
    expect(shown(t).at(-1)).toBe('the');
    expect(log).toHaveLength(0);
  });

  it('composition: the text built by an input method is the draft as a whole; spaces inside it are not breaks; the end of composition reads the result', () => {
    const { t, tf, field, mirror, log } = make();
    mirror.compositionStart();
    field.value = `${S}п`;
    mirror.input(true);
    field.value = `${S}привет`;
    mirror.input(true);
    expect(shown(t).at(-1)).toBe('привет');
    expect(field.value).toBe(`${S}привет`); // the field is not rewritten under the input method
    field.value = `${S}ni hao`;
    mirror.input(true);
    expect(shown(t).at(-1)).toBe('ni hao');
    expect(log).toHaveLength(0);
    field.value = `${S}привет мир`;
    mirror.compositionEnd();
    expect(texts(t).at(-1)).toBe('привет');
    expect(tf.typedText).toBe('мир');
    expect(field.value).toBe(`${S}мир`);
    expect(log).toHaveLength(1);
  });

  it('several words in one value (a paste): each finished one is a step, the last stays the draft', () => {
    const { t, tf, log, field, mirror } = make([]);
    field.value = `${S}a b c`;
    mirror.input();
    expect(texts(t)).toEqual(['a', 'b']);
    expect(log).toHaveLength(2);
    expect(tf.typedText).toBe('c');
    expect(field.value).toBe(`${S}c`);
  });

  it('an empty field with no draft and no sentinel is Backspace; a value emptied while a word was typed is not', () => {
    const { t, tf, field, mirror, log, keys } = make();
    field.value = '';
    mirror.input();
    expect(t.items).toHaveLength(4); // the handwritten word before the cursor went
    expect(field.value).toBe(S);
    keys('abc');
    field.value = ''; // everything selected and deleted
    mirror.input();
    expect(tf.typedText).toBe('');
    expect(t.items).toHaveLength(4);
    expect(log).toHaveLength(1);
  });

  it('the field never shows the sentinel to the model, wherever it ended up', () => {
    const { tf, field, mirror } = make();
    field.value = `${S}ab${S}c`;
    mirror.input();
    expect(tf.typedText).toBe('abc');
  });

  it('on a broken (read-only) block typing is refused with a toast and changes nothing', () => {
    const { tf, toasts, field, mirror } = make();
    const broken = new TextObject({ id: 'b', bounds: { x: 0, y: 0, w: 480, h: 48 }, z: 0, updatedAt: 0, broken: 'x' }, undefined, m);
    tf.enter(broken);
    field.value = `${S}ab `;
    mirror.input();
    expect(broken.items).toHaveLength(0);
    expect(broken.draft).toBeNull();
    expect(toasts).toHaveLength(1);
  });

  it('keyboardHeight: what the visual viewport lost at the bottom; never negative', () => {
    expect(keyboardHeight(1000, 600, 0)).toBe(400);
    expect(keyboardHeight(1000, 600, 50)).toBe(350);
    expect(keyboardHeight(1000, 1000, 0)).toBe(0);
    expect(keyboardHeight(1000, 1010, 0)).toBe(0);
  });

  it('the field attributes: autocorrect, auto-capitalization and spell-check off', () => {
    expect(FIELD_ATTRS.autocorrect).toBe('off');
    expect(FIELD_ATTRS.autocapitalize).toBe('off');
    expect(FIELD_ATTRS.spellcheck).toBe('false');
  });

  it('the CSS of the field: 16 px (no Safari zoom), selectable (iOS types into nothing else), the panel above the keyboard', async () => {
    const { projectRoot, readText } = await import('../build/pwaBuild.mjs');
    const css = readText(`${projectRoot()}/src/style.css`);
    const rule = /#kbfield\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/font-size:\s*16px/);
    expect(rule).toMatch(/user-select:\s*text/);
    expect(rule).toMatch(/width:\s*1px/);
    expect(css).toMatch(/#textbar\s*\{[^}]*var\(--kb/);
  });
});

describe('widths come from the injected measure', () => {
  const clock = () => 1;

  it('a typed word is as wide as the measure says, not as approxTextWidth', () => {
    const t = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0, items: [typedWord('hello')] }, clock, m);
    expect(t.widthsOf()).toEqual([50]);
    expect(t.widthsOf()).not.toEqual([approxTextWidth('hello')]);
    const approx = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0, items: [typedWord('hello')] }, clock);
    expect(approx.widthsOf()).toEqual([approxTextWidth('hello')]); // the default exists, the injected one overrides it
  });

  it('the layout wraps by the injected widths, in a mixed flow', () => {
    // 480 wide: right limit 472. ink 100 | typed 'hello' 50 | ink 300 | typed 'a'.
    const items = [ink(1, 100), typedWord('hello'), ink(2, 300), typedWord('a')];
    const t = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0, items }, clock, m);
    const x1 = TEXT_PAD_X + 100 + SPACE_WIDTH; // 122
    // after 'hello' ends at 172; 172 + 14 + 300 = 486 > 472: the second ink wraps
    expect(t.layout.placed).toEqual([
      { x: TEXT_PAD_X, line: 0 },
      { x: x1, line: 0 },
      { x: TEXT_PAD_X, line: 1 },
      { x: TEXT_PAD_X + 300 + SPACE_WIDTH, line: 1 },
    ]);
    expect(t.bounds.h).toBe(2 * LINE_HEIGHT);
    // The same words under a metric of 20 per letter: 'hello' is 100 wide and the fourth goes elsewhere.
    const wide = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0, items }, clock, (s) => 20 * s.length);
    expect(wide.widthsOf()).toEqual([100, 100, 300, 20]);
  });

  it('a long typed word is never split: it runs past the right edge on a line of its own', () => {
    const items = [ink(1, 100), typedWord('x'.repeat(60))];
    const t = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0, items }, clock, m);
    expect(t.layout.placed[1]).toEqual({ x: TEXT_PAD_X, line: 1 });
    expect(t.widthsOf()[1]).toBe(600);
  });

  it('a page hands its measure to the text blocks it creates and to the ones it loads; the width is not stored', async () => {
    const page = newPage();
    const t = page.addText({ x: 0, y: 0 })!;
    expect(t.widthOf(typedWord('abc'))).toBe(30);
    t.setItems([ink(1), typedWord('hello'), ink(2), typedWord('мир')]);
    const before = { widths: t.widthsOf(), layout: t.layout, hash: t.contentHash, flow: t.encodeFlow(), ink: t.encode() };
    const bytes = writeWbpage(page.toStored());
    const stored = await readWbpage(bytes);
    // On the same device (the same measure) the flow after loading is the same flow.
    const back = Page.fromStored(stored, [], Date.now, undefined, decodeInk, m);
    const u = back.find(t.id) as TextObject;
    expect(u.items).toEqual(t.items);
    expect(u.widthsOf()).toEqual(before.widths);
    expect(u.layout).toEqual(before.layout);
    expect(u.contentHash).toBe(before.hash);
    expect(u.encodeFlow()).toEqual(before.flow);
    expect(u.encode()).toEqual(before.ink);
    // The file holds no widths of typed words: another font would lay the same flow out differently.
    const other = Page.fromStored(stored, [], Date.now, undefined, decodeInk, (s) => 20 * s.length);
    expect((other.find(t.id) as TextObject).widthsOf()[1]).toBe(100);
    expect((other.find(t.id) as TextObject).contentHash).toBe(before.hash);
  });

  it('typed words at a different line height and font size: the constants say the font fits the line', () => {
    // The x-height of the system fonts is about 0.52 em: the typed body stands within 15% of the handwritten one.
    expect(Math.abs(TEXT_FONT_SIZE * 0.52 - X_HEIGHT) / X_HEIGHT).toBeLessThan(0.15);
  });
});

describe('storage and index of a mixed flow', () => {
  const mixed = (): FlowItem[] => [ink(1, 60), typedWord('one'), ink(2, 70), typedWord('two, "три" 👍'), ink(3, 80)];

  it('saving and opening a page with a mixed flow gives the same flow and the same bytes', async () => {
    const page = newPage();
    const t = page.addText({ x: 0, y: 0 })!;
    t.setItems(mixed());
    const first = writeWbpage(page.toStored());
    const back = Page.fromStored(await readWbpage(first), [], Date.now, undefined, decodeInk, m);
    const u = back.find(t.id) as TextObject;
    expect(u.broken).toBeUndefined();
    expect(u.items).toEqual(t.items);
    expect(texts(u)).toEqual(['#', 'one', '#', 'two, "три" 👍', '#']);
    expect(u.contentHash).toBe(t.contentHash);
    expect(writeWbpage(back.toStored())).toEqual(first);
  });

  it('the flow file keeps typed text verbatim; the strokes in the .ink follow the handwritten words only', () => {
    const items = mixed();
    const flow = JSON.parse(new TextDecoder().decode(encodeFlow(items))) as { items: { type: string; text?: string; first?: number; count?: number }[] };
    expect(flow.items.map((i) => i.type)).toEqual(['ink', 'text', 'ink', 'text', 'ink']);
    expect(flow.items[3]!.text).toBe('two, "три" 👍');
    expect(flow.items.filter((i) => i.type === 'ink').map((i) => [i.first, i.count])).toEqual([[0, 1], [1, 1], [2, 1]]);
    const back = parseFlow(encodeFlow(items), items.flatMap((it) => (it.type === 'ink' ? it.strokes : [])));
    expect(back).toEqual(items);
  });

  it('indexFragments: only the typed words, in flow order, one fragment of this object', () => {
    const page = newPage();
    const t = page.addText({ x: 0, y: 0 })!;
    t.setItems(mixed());
    expect(t.indexFragments()).toEqual([{ objectId: t.id, text: 'one two, "три" 👍' }]);
    t.setItems([typedWord('b'), ink(1), typedWord('a'), typedWord('c')]);
    expect(t.indexFragments()).toEqual([{ objectId: t.id, text: 'b a c' }]); // the order of the flow, not alphabetical
  });

  it('indexFragments: handwritten words are skipped; no typed words, no fragment; an empty block, none', () => {
    const page = newPage();
    const t = page.addText({ x: 0, y: 0 })!;
    expect(t.indexFragments()).toEqual([]);
    t.setItems([ink(1), ink(2)]);
    expect(t.indexFragments()).toEqual([]);
    t.setItems([ink(1), typedWord('x'), ink(2)]);
    expect(t.indexFragments()).toEqual([{ objectId: t.id, text: 'x' }]);
    const text = t.indexFragments()[0]!.text;
    expect(text).not.toMatch(/#|ink|undefined|\[object/);
  });

  it('indexFragments know the saved words only: a draft is not in it, a finished word is', () => {
    const { t, keys } = make([]);
    keys('abc');
    expect(t.draft?.text).toBe('abc');
    expect(t.indexFragments()).toEqual([]);
    keys(' ');
    expect(t.indexFragments()).toEqual([{ objectId: t.id, text: 'abc' }]);
  });
});

describe('the page ceiling', () => {
  function atCeiling() {
    const page = newPage();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!; // the bottom is exactly at the ceiling
    appendWord(page, t, ink(1, 140));
    const toasts: string[] = [];
    const host: PenHost = { page, pageCam: { x: 0, y: -t.bounds.y, scale: 1 }, ceilingText: 'C', record: () => {}, changed: () => {}, drawFinished: () => {}, redrawMain: () => {}, toast: (msg) => void toasts.push(msg) };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    const field = { value: S };
    return { page, t, tf, toasts, field, mirror: new FieldMirror(field, tf) };
  }

  it('a word that would make the block grow past it is not inserted: a toast names it, the flow and the cursor stay, the field is cleared', () => {
    const { t, tf, toasts, field, mirror } = atCeiling();
    field.value = `${S}hello`; // 50 wide: does not fit on line 0 after the 140 wide word (8 + 140 + 14 + 50 > 152)
    mirror.input();
    expect(shown(t)).toEqual(['#', 'hello']); // while typing it is seen, in the second line
    expect(t.bounds.h).toBe(2 * LINE_HEIGHT);
    expect(t.committedBounds.h).toBe(LINE_HEIGHT);
    field.value = `${S}hello `;
    mirror.input();
    expect(t.items).toHaveLength(1);
    expect(t.draft).toBeNull();
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toContain('hello');
    expect(tf.cursorIndex).toBe(1);
    expect(field.value).toBe(S);
  });

  it('a shorter word that fits is inserted at the same place; deleting is always possible', () => {
    const { t, tf, toasts, field, mirror } = atCeiling();
    field.value = `${S}hi `; // 20 wide: 8 + 140 + 14 + 20 = 182 > 152 still wraps
    mirror.input();
    expect(t.items).toHaveLength(1);
    expect(toasts).toHaveLength(1);
    tf.typeBackspace(); // the handwritten word goes
    expect(t.items).toHaveLength(0);
    field.value = `${S}hi `;
    mirror.input();
    expect(texts(t)).toEqual(['hi']);
  });

  it('a reopened word that cannot grow keeps its old text, with a toast', () => {
    const page = newPage();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!;
    t.setItems([ink(1, 70), typedWord('ab')]);
    const toasts: string[] = [];
    const host: PenHost = { page, pageCam: { x: 0, y: -t.bounds.y, scale: 1 }, ceilingText: 'C', record: () => {}, changed: () => {}, drawFinished: () => {}, redrawMain: () => {}, toast: (msg) => void toasts.push(msg) };
    const tf = new TextFocus(host, () => zone, () => {});
    tf.enter(t);
    tf.typeBackspace(); // reopened as 'a'
    tf.type('abcdefghij'); // 100 wide: 8 + 70 + 14 + 100 > 152
    tf.finishTyping();
    expect(texts(t)).toEqual(['#', 'ab']);
    expect(toasts).toHaveLength(1);
  });
});

describe('the zone and the keyboard', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A word written in the zone (the zone's top is zone.y). */
  function write(tf: TextFocus, text = 'ono', h = 50): void {
    for (const s of word(text, { h })) {
      const pts = s.points.map((p) => pt(p.x, p.y + zone.y + ZONE_BASELINE - 150, p.t));
      const g = tf.down([pts[0]!])!;
      g.move(pts.slice(1), []);
      g.up();
    }
  }

  it('while the zone is hidden the pen does nothing there; it comes back on show', () => {
    const { tf } = make();
    expect(tf.down([pt(10, zone.y + 50)])).not.toBeNull();
    tf.setZoneHidden(true);
    expect(tf.zoneIsHidden).toBe(true);
    expect(tf.down([pt(10, zone.y + 50)])).toBeNull();
    expect(tf.down([pt(60, 10)])).not.toBeNull(); // the block still takes taps
    tf.setZoneHidden(false);
    expect(tf.down([pt(10, zone.y + 50)])).not.toBeNull();
  });

  it('hiding the zone ends a handwritten pass first: nothing written is left hanging', () => {
    const { t, tf } = make();
    write(tf);
    expect(tf.pending.length).toBeGreaterThan(0);
    tf.setZoneHidden(true);
    expect(tf.pending).toHaveLength(0);
    expect(t.items).toHaveLength(6);
    expect(t.items[5]!.type).toBe('ink');
  });

  it('a double tap in the hidden zone leaves the focus (it is empty space then); with the zone shown it does not', () => {
    const { tf } = make();
    const cam = { x: 0, y: 0, scale: 1 };
    expect(tf.exitsOnDoubleTap({ x: 10, y: zone.y + 50 }, cam)).toBe(false);
    tf.setZoneHidden(true);
    expect(tf.exitsOnDoubleTap({ x: 10, y: zone.y + 50 }, cam)).toBe(true);
  });

  it('typing after an unfinished handwritten pass: the pass ends first (it goes in), the typed word follows it', () => {
    const { t, tf, log } = make([]);
    write(tf);
    tf.type('abc');
    expect(t.items).toHaveLength(1);
    expect(t.items[0]!.type).toBe('ink');
    expect(shown(t)).toEqual(['#', 'abc']);
    tf.finishTyping();
    expect(texts(t)).toEqual(['#', 'abc']);
    expect(log).toHaveLength(2);
  });

  it('writing in the zone while a word is being typed: the typed word ends first, the ink goes after it', () => {
    const { t, tf, log } = make([]);
    tf.type('abc');
    write(tf);
    expect(texts(t)).toEqual(['abc']);
    vi.advanceTimersByTime(WORD_PAUSE_MS);
    expect(texts(t)).toEqual(['abc', '#']);
    expect(log).toHaveLength(2);
    expect(tf.cursorIndex).toBe(2);
  });

  it('a new focus starts with no draft and the zone shown', () => {
    const { t, tf } = make();
    tf.type('abc');
    tf.setZoneHidden(true);
    tf.exit();
    tf.enter(t);
    expect(tf.typedText).toBe('');
    expect(tf.zoneIsHidden).toBe(false);
  });
});

describe('the view with the keyboard open: the zone takes no room', () => {
  const W = 1000;
  const H = 800;
  const bars = { top: 64, bottom: 80 };
  const r = { x: 0, y: 0, w: 480, h: 8 * LINE_HEIGHT };

  it('textFocusFrame and scrollText use the zone height they are given', () => {
    const withZone = textFocusFrame(r, W, H, bars, PAGE_SCALE);
    const noZone = textFocusFrame(r, W, H, bars, PAGE_SCALE, 0);
    // A block taller than the free area is shown at its end: the end sits above the zone, or above the bottom bar.
    const end = (c: { y: number; scale: number }) => (r.y + r.h) * c.scale + c.y;
    expect(end(withZone)).toBeCloseTo(H - bars.bottom - ZONE_H - TEXT_FOCUS_MARGIN, 6);
    expect(end(noZone)).toBeCloseTo(H - bars.bottom - TEXT_FOCUS_MARGIN, 6);
    const down = scrollText(noZone, r, -1e6, H, bars, 0);
    expect(down.y).toBeCloseTo(noZone.y, 6); // already at the end-aligned limit
  });

  it('revealEnd keeps the cursor line above the keyboard (the panel sits above it, so the bottom inset holds it)', () => {
    const kb = 340;
    const barsKb = { top: 64, bottom: 80 + kb };
    const cam = textFocusFrame(r, W, H, barsKb, PAGE_SCALE, 0);
    const line = { x: 0, y: 7 * LINE_HEIGHT, w: 480, h: LINE_HEIGHT };
    const rev = revealEnd({ ...cam, y: cam.y + 400 }, line, H, barsKb, 0);
    expect((line.y + line.h) * rev.scale + rev.y).toBeLessThanOrEqual(H - barsKb.bottom - TEXT_FOCUS_MARGIN + 1e-6);
  });
});
