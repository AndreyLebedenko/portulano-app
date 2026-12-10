// Step 10.3: copy, cut, duplicate and paste of the word of a text block (Р-10.1, Р-5.4, Р-6.3, М-31, К-15): the record of
// words (the flow as the block saves it, without loss), the paste at the cursor of the same block, another block,
// another page and after a restart, the replacement of the selected word, one history step per command, the ceiling of
// the page, the word that is still being typed, the "Вставить" button, the keys in text focus, and the system clipboard
// (the picture of both kinds of word, the text of a typed one only).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardController, commandOfKey, pasteAvailable, type ClipboardHost, type KeyLike } from '../src/app/clipboardController';
import { ClipboardStore } from '../src/app/clipboardStore';
import type { PenHost } from '../src/app/penTools';
import type { SnapshotCanvas } from '../src/app/snapshot';
import { MetaKey } from '../src/app/storage';
import { ITEMS_PNG_MARGIN, itemsPngSize, wordsPlainText, wordsPng } from '../src/app/systemClipboard';
import { TextFocus } from '../src/app/textFocus';
import { Toolbars, initialTools } from '../src/app/toolbars';
import { FIELD_SENTINEL, FieldMirror } from '../src/app/typingField';
import { decodeInk, encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { CLIPBOARD_VERSION, blocksEntry, canvasItemsEntry, decodeEntry, decodeFlowItems, encodeEntry, flowItemsEntry, type FlowItemsEntry } from '../src/model/clipboard';
import { STROKE_KIND } from '../src/model/canvasItems';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { History, type Command } from '../src/model/history';
import { Page } from '../src/model/page';
import { BASELINE, LINE_HEIGHT, SPACE_WIDTH, typedWord, type FlowItem, type InkGlyph, type MeasureText } from '../src/model/textFlow';
import { TextObject } from '../src/model/textObject';
import { ZONE_H } from '../src/view/layout';
import { memoryMeta, settle } from './helpers/fakeShow';

const S = FIELD_SENTINEL;
/** A deterministic metric: 10 page units per letter. */
const measure: MeasureText = (text) => 10 * Array.from(text).length;

// ---------- words with every field set ----------

/**
 * A handwritten word of two strokes whose values the bytes keep exactly (coordinates multiples of the step, pressure k/255):
 * the first has tilt and a step of 1/16, the second has none and a step of 1/4096 and another colour and width.
 */
function ink(tag: number, width = 100): InkGlyph {
  const first: Stroke = {
    tool: 0,
    color: 0x2f7df6ff,
    width: 2,
    quantStep: 1 / 16,
    points: Array.from({ length: 5 }, (_, i) => ({ x: (i * width) / 4, y: -tag - i * 1.5, pressure: (40 + i * 30) / 255, tiltX: 10 + i, tiltY: -20 - i, t: i * 8 })),
  };
  const second: Stroke = {
    tool: 0,
    color: 0xd62d2dff,
    width: 0.5,
    quantStep: 1 / 4096,
    points: Array.from({ length: 3 }, (_, i) => ({ x: i * 0.25, y: -tag + i / 128, pressure: (200 - i * 20) / 255, t: i * 8 })),
  };
  return { type: 'ink', width, strokes: [first, second] };
}

const five = (): FlowItem[] => [1, 2, 3, 4, 5].map((i) => ink(i));

// ---------- the record ----------

describe('record of words (model)', () => {
  it('a handwritten word keeps every field of every stroke and point (pressure, tilt, time, step of quantization) and its width, through the bytes of the device', () => {
    const w = ink(7, 96);
    const e = flowItemsEntry([w], 'p1', 'b1', 5)!;
    expect(e).toMatchObject({ version: CLIPBOARD_VERSION, kind: 'flow-items', source: { pageId: 'p1', ids: ['b1'] }, copiedAt: 5 });
    const back = decodeEntry(encodeEntry(e))!;
    expect(back).toEqual(e);
    const [out] = decodeFlowItems(back as FlowItemsEntry)! as InkGlyph[];
    expect(out).toEqual(w); // the very same word, field for field
    expect(out!.width).toBe(96);
    expect(out!.strokes.map((s) => s.quantStep)).toEqual([1 / 16, 1 / 4096]);
    expect(out!.strokes[0]!.points[2]).toMatchObject({ pressure: 100 / 255, tiltX: 12, tiltY: -22, t: 16 });
    expect(out!.strokes[1]!.points[1]!.tiltX).toBeUndefined();
    expect(out!.strokes[1]!.color).toBe(0xd62d2dff);
  });

  it('is stored the way a block keeps its flow: an .ink file of the strokes and the flow file', () => {
    const e = flowItemsEntry([ink(1), typedWord('hi')], 'p1', 'b1', 5)!;
    expect(Array.from(e.ink.slice(0, 4))).toEqual([0x57, 0x49, 0x4e, 0x4b]); // "WINK"
    expect(decodeInk(e.ink)).toHaveLength(2);
    const flow = JSON.parse(new TextDecoder().decode(e.flow)) as { version: number; items: unknown[] };
    expect(flow.version).toBe(1);
    expect(flow.items).toEqual([
      { type: 'ink', first: 0, count: 2, width: 100 },
      { type: 'text', text: 'hi' },
    ]);
  });

  it('a typed word is its text; a list of words (the record holds a list) comes back in order', () => {
    const t = flowItemsEntry([typedWord('привет')], 'p1', 'b1', 5)!;
    expect(decodeFlowItems(t)).toEqual([{ type: 'text', text: 'привет' }]);
    expect(decodeInk(t.ink)).toEqual([]);
    const list = [ink(1, 60), typedWord('ab'), ink(2, 80)];
    const e = flowItemsEntry(list, 'p1', 'b1', 5)!;
    expect(decodeFlowItems(decodeEntry(encodeEntry(e)) as FlowItemsEntry)).toEqual(list);
  });

  it('every read gives new objects: two pastes never share a stroke', () => {
    const e = flowItemsEntry([ink(1)], 'p1', 'b1', 5)!;
    const a = decodeFlowItems(e)![0] as InkGlyph;
    const b = decodeFlowItems(e)![0] as InkGlyph;
    expect(a.strokes[0]).not.toBe(b.strokes[0]);
  });

  it('no words, no entry', () => {
    expect(flowItemsEntry([], 'p', 'b', 0)).toBeNull();
  });

  /** The bytes of the entry with the header (and, with `tail`, the blobs) changed. */
  function altered(patch: (h: Record<string, unknown>) => void, tail?: (blobs: Uint8Array) => Uint8Array): Uint8Array {
    const bytes = encodeEntry(flowItemsEntry([ink(1), typedWord('ab')], 'p1', 'b1', 5)!);
    const len = new DataView(bytes.buffer).getUint32(4);
    const h = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))) as Record<string, unknown>;
    patch(h);
    const head = new TextEncoder().encode(JSON.stringify(h));
    const blobs = tail ? tail(bytes.slice(8 + len)) : bytes.slice(8 + len);
    const out = new Uint8Array(8 + head.length + blobs.length);
    out.set(bytes.subarray(0, 4), 0);
    new DataView(out.buffer).setUint32(4, head.length);
    out.set(head, 8);
    out.set(blobs, 8 + head.length);
    return out;
  }

  it('a damaged, foreign or newer record reads as an empty clipboard, without an error', () => {
    expect(decodeEntry(altered(() => {}))).not.toBeNull(); // the helper itself is faithful
    expect(decodeEntry(altered((h) => (h.version = CLIPBOARD_VERSION + 1)))).toBeNull();
    expect(decodeEntry(altered((h) => (h.ink = (h.ink as number) + 1)))).toBeNull(); // the sizes do not match the bytes
    expect(decodeEntry(altered((h) => (h.flow = (h.flow as number) - 1)))).toBeNull();
    expect(decodeEntry(altered((h) => delete h.ink))).toBeNull();
    expect(decodeEntry(altered((h) => delete h.flow))).toBeNull();
    expect(decodeEntry(altered((h) => (h.flow = 'x')))).toBeNull();
    expect(decodeEntry(altered((h) => (h.source = { pageId: 'p', ids: [] })))).toBeNull();
    expect(decodeEntry(altered((h) => (h.source = { pageId: 'p', ids: ['a', 'b'] })))).toBeNull();
    expect(decodeEntry(altered((h) => (h.kind = 'flow-items-2')))).toBeNull();
    expect(decodeEntry(altered(() => {}, (b) => b.slice(0, b.length - 1)))).toBeNull(); // cut short
    expect(decodeEntry(altered(() => {}, (b) => new Uint8Array([...b, 0])))).toBeNull(); // an extra byte
    expect(decodeEntry(altered(() => {}, (b) => b.map((x, i) => (i < 4 ? 0 : x))))).toBeNull(); // not an .ink file
    // the flow that does not match the strokes: not JSON, or a word that refers past the strokes
    expect(decodeEntry(altered(() => {}, (b) => b.map((x, i) => (i >= b.length - 5 ? 0x7e : x))))).toBeNull(); // the flow file is the last blob
    const e = flowItemsEntry([ink(1), typedWord('ab')], 'p1', 'b1', 5)!;
    expect(decodeEntry(encodeEntry({ ...e, ink: encodeInk([ink(1).strokes[0]!]) }))).toBeNull(); // the word has two strokes, the .ink one
    expect(decodeEntry(encodeEntry({ ...e, ink: encodeInk([...ink(1).strokes, ink(2).strokes[0]!]) }))).toBeNull(); // a stroke that belongs to no word
  });

  it('a record of words with no word in it reads as an empty clipboard', () => {
    const empty = flowItemsEntry([typedWord('x')], 'p', 'b', 0)!;
    const noWords: FlowItemsEntry = { ...empty, flow: new TextEncoder().encode(JSON.stringify({ version: 1, lineHeight: LINE_HEIGHT, baseline: BASELINE, items: [] })) };
    expect(decodeEntry(encodeEntry(noWords))).toBeNull();
  });

  it('records of blocks and of canvas items are read as before', () => {
    let n = 0;
    const page = new Page({ pageId: 'p1', projectId: 'pr', title: 't' }, () => 1, () => `id${n++}`);
    const c = page.addCanvas({ x: 0, y: 0, w: 300, h: 200 })!;
    c.setStrokes([ink(1).strokes[0]!]);
    const blocks = blocksEntry([c], 'p1', 1)!;
    expect(decodeEntry(encodeEntry(blocks))).toEqual(blocks);
    const items = canvasItemsEntry([{ kind: STROKE_KIND, items: [ink(2).strokes[0]!] }], 'p1', c.id, 2)!;
    expect(decodeEntry(encodeEntry(items))).toEqual(items);
    const word = flowItemsEntry([ink(3)], 'p1', 'b', 3)!;
    expect(decodeEntry(encodeEntry(word))?.kind).toBe('flow-items');
  });
});

// ---------- the rig: pages with text blocks, the real text focus, the real controller ----------

const pt = (x: number, y = 10): InputPoint => ({ x, y, pressure: 128 / 255, t: 0, pointerType: 'pen' });
const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };

function newPage(pageId: string): Page {
  let t = 1000;
  let n = 0;
  return new Page({ pageId, projectId: 'pr', title: 't', measure }, () => (t += 1), () => `${pageId}-${n++}`);
}

interface Options {
  items?: FlowItem[];
  /** Width of the first text block. */
  w?: number;
  /** y of the first text block (a block at the ceiling for the refusal tests). */
  y?: number;
}

function rig(o: Options = {}) {
  const page = newPage('p1');
  page.addCanvas({ x: 0, y: 2000, w: 200, h: 200 });
  const t = page.addText({ x: 0, y: o.y ?? 0 }, o.w ?? 480)!;
  t.setItems(o.items ?? five());
  const t2 = page.addText({ x: 0, y: 600 }, 480)!;
  t2.setItems([typedWord('zz')]);
  const pageB = newPage('p2');
  pageB.addCanvas({ x: 0, y: 2000, w: 200, h: 200 });
  const tB = pageB.addText({ x: 0, y: 0 }, 480)!;
  tB.setItems([typedWord('one'), typedWord('two')]);

  const state = { page, focus: 'text' as 'page' | 'canvas' | 'text' };
  const histories = new Map<string, History>();
  const hist = (id: string) => histories.get(id) ?? (histories.set(id, new History()), histories.get(id)!);
  const toasts: string[] = [];
  const reveals: unknown[] = [];
  const recorded: Command[] = [];
  const record = (cmd: Command | null, scope?: { id: string }) => {
    if (!cmd) return;
    recorded.push(cmd);
    hist(scope?.id ?? 'page').push(cmd);
  };
  let tf!: TextFocus;
  const penHost: PenHost = {
    get page() {
      return state.page;
    },
    get pageCam() {
      return { x: 0, y: -(tf.block?.bounds.y ?? 0), scale: 1 }; // the block in focus has its top at the top of the screen
    },
    ceilingText: 'C',
    record: (cmd, scope) => record(cmd, scope),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: (m) => void toasts.push(m),
  };
  const field = { value: S };
  let mirror!: FieldMirror;
  tf = new TextFocus(penHost, () => zone, (_o, r) => reveals.push(r), () => mirror?.sync());
  mirror = new FieldMirror(field, tf);
  tf.enter(t);

  const kv = new Map<string, unknown>();
  const writes: { types: Record<string, Promise<Blob>> }[] = [];
  const system = {
    write: vi.fn(async (items: unknown[]) => void writes.push(...(items as { types: Record<string, Promise<Blob>> }[]))),
    item: (types: Record<string, Promise<Blob>>) => ({ types }),
  };
  const wordsPicture = vi.fn(async (_items: readonly FlowItem[], _w: (it: FlowItem) => number) => ({ blob: new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }), width: 120, height: 64 }));
  const typingField = { tagName: 'INPUT' }; // the hidden field of the keyboard
  let refreshed = 0;
  const host: ClipboardHost = {
    page: () => state.page,
    focusKind: () => state.focus,
    selected: () => null,
    view: () => ({ x: 0, y: 0, w: 1, h: 1 }),
    deleteSelected: () => {},
    record,
    showPasted: () => {},
    canvas: () => null,
    itemSelection: () => null,
    finishPen: () => {},
    sheetView: () => ({ view: { x: 0, y: 0, w: 1, h: 1 }, scale: 1 }),
    deleteItems: () => {},
    showPastedItems: () => {},
    text: () => (state.focus === 'text' && tf.block ? { obj: tf.block, selected: tf.selectedIndex, selectedByBuffer: tf.selectedByBuffer, cursor: tf.cursorIndex } : null),
    settleText: () => tf.flush(),
    deleteWord: () => tf.deleteSelected(),
    showPastedWords: (_obj, at, count) => tf.pasted(at, count),
    isTypingField: (target) => (target as unknown) === typingField,
    toast: (m) => void toasts.push(m),
    refresh: () => void refreshed++,
    ceilingText: 'C',
  };
  const store = new ClipboardStore(async () => memoryMeta(kv));
  let clock = 5000;
  const now = () => (clock += 1);
  const ctl = new ClipboardController(host, store, { system, wordsPicture, now });
  return {
    page,
    pageB,
    t,
    t2,
    tB,
    tf,
    ctl,
    host,
    store,
    kv,
    hist,
    toasts,
    reveals,
    recorded,
    state,
    field,
    mirror,
    writes,
    system,
    wordsPicture,
    typingField,
    now,
    refreshed: () => refreshed,
    /** A pen tap at x on the first line of the block in focus: a word is selected, or the cursor goes to a gap. */
    tap(x: number, y = 10) {
      const g = tf.down([pt(x, y)]);
      expect(g).not.toBeNull();
      g!.up();
    },
    /** Letters one by one, as a hardware keyboard does. */
    keys(s: string) {
      for (const ch of s) {
        field.value += ch;
        mirror.input();
      }
    },
    /** The app's undo of the block in focus: the word being typed ends first, then one step is undone. */
    undo(id = tf.block!.id) {
      tf.flush();
      return tf.afterHistory(hist(id).undo(), false);
    },
    redo(id = tf.block!.id) {
      tf.flush();
      return tf.afterHistory(hist(id).redo(), true);
    },
    /** To another block, maybe of another page. */
    focusOn(b: TextObject, p: Page = state.page) {
      tf.exit();
      state.page = p;
      tf.enter(b);
    },
    /** A controller that starts anew on the same storage, as after a restart of the app. */
    restarted() {
      return new ClipboardController(host, new ClipboardStore(async () => memoryMeta(kv)), { system: null, now });
    },
  };
}

/** Words 0 to 3 stand on line 0 at x = 8, 122, 236, 350 (100 wide each), word 4 wraps: a tap at these x selects the word. */
const X = [50, 170, 280, 400];
/** x of the gaps: before word 1, 2, 3. */
const GAP = [115, 229, 343];

/** The handwritten words of the block as the (strokes' first point y) tags, to tell them apart. */
const tags = (t: TextObject): (number | string)[] => t.items.map((it) => (it.type === 'ink' ? -it.strokes[0]!.points[0]!.y : it.text));

beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
afterEach(() => vi.unstubAllGlobals());

describe('copy', () => {
  it('copies the selected word: the history is not touched, the flow stays, both clipboards get it; nothing selected: nothing happens', async () => {
    const r = rig();
    expect(r.ctl.copy()).toBe(false);
    expect(r.ctl.entry).toBeNull();
    r.tap(X[1]!);
    expect(r.tf.selectedIndex).toBe(1);
    expect(r.ctl.copy()).toBe(true);
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 0, redo: 0 });
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.tf.selectedIndex).toBe(1); // still selected
    expect(r.ctl.entry).toMatchObject({ kind: 'flow-items', source: { pageId: 'p1', ids: [r.t.id] } });
    expect(decodeFlowItems(r.ctl.entry as FlowItemsEntry)).toEqual([r.t.items[1]]);
    expect(r.writes).toHaveLength(1);
    await settle();
    expect(r.kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    expect(r.ctl.diagLine()).toContain('слов 1');
    expect(r.ctl.diagLine()).toContain('PNG 120×64');
    const [shown, widthOf] = r.wordsPicture.mock.calls[0]!;
    expect(shown).toEqual([r.t.items[1]]); // the picture is of the selected word only
    expect(widthOf(r.t.items[1]!)).toBe(100);
    expect(widthOf(typedWord('abc'))).toBe(30); // a typed word is measured by the page
  });

  it('a typed word is copied too', () => {
    const r = rig({ items: [typedWord('hello'), ink(2)] });
    r.tap(30);
    expect(r.ctl.copy()).toBe(true);
    expect(decodeFlowItems(r.ctl.entry as FlowItemsEntry)).toEqual([typedWord('hello')]);
  });

  it('the single clipboard: a word replaces a block or strokes and the other way round', () => {
    const r = rig();
    const rt = { ...r.host, focusKind: () => r.state.focus, selected: () => r.t };
    const ctl = new ClipboardController(rt, r.store, { system: null, now: r.now });
    r.state.focus = 'page';
    expect(ctl.copy()).toBe(true);
    expect(ctl.entry?.kind).toBe('blocks');
    r.state.focus = 'text';
    r.tap(X[0]!);
    expect(ctl.copy()).toBe(true);
    expect(ctl.entry?.kind).toBe('flow-items');
    r.state.focus = 'page';
    expect(ctl.copy()).toBe(true);
    expect(ctl.entry?.kind).toBe('blocks');
  });
});

describe('paste at the cursor', () => {
  it('goes into the cursor gap, not to the end of the flow; ONE history step; the pasted word is selected, the cursor stands after it', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy(); // word 1 (tag 1)
    r.tap(GAP[1]!); // the cursor between word 2 and word 3 (gap 2)
    expect(r.tf.selectedIndex).toBeNull();
    expect(r.tf.cursorIndex).toBe(2);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 2, 1, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.tf.selectedIndex).toBe(2);
    expect(r.tf.cursorIndex).toBe(3);
    expect(r.t.items[2]).toEqual(decodeFlowItems(r.ctl.entry as FlowItemsEntry)![0]); // the same word, field for field
    expect(r.reveals.length).toBeGreaterThan(0); // the line is brought into view
    r.undo();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.tf.cursorIndex).toBe(2); // back at the place of the edit
    expect(r.tf.selectedIndex).toBeNull();
    r.redo();
    expect(tags(r.t)).toEqual([1, 2, 1, 3, 4, 5]);
  });

  it('with the cursor at the end (the block was just entered) the word goes to the end', () => {
    const r = rig();
    r.tap(X[2]!);
    r.ctl.copy();
    r.focusOn(r.t);
    expect(r.tf.cursorIndex).toBe(5);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5, 3]);
  });

  it('with a word selected the pasted word REPLACES it (one step), and is selected; undo gives the old word back', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy(); // tag 1
    r.tap(X[2]!); // select word 3 (tag 3)
    expect(r.tf.selectedIndex).toBe(2);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 2, 1, 4, 5]); // five words, the third is the copy: not six
    expect(r.hist(r.t.id).sizes.undo).toBe(1);
    expect(r.tf.selectedIndex).toBe(2);
    expect(r.tf.cursorIndex).toBe(3);
    r.undo();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    r.redo();
    expect(tags(r.t)).toEqual([1, 2, 1, 4, 5]);
  });

  it('"Вставить" three times after a tap on a gap gives three copies in a row, each pasted word selected in turn (a step each)', () => {
    const r = rig({ items: [ink(1), ink(2)] });
    r.tap(50);
    r.ctl.copy();
    r.tap(115); // the gap between the two words
    for (const n of [1, 2, 3]) {
      r.ctl.paste();
      expect(tags(r.t)).toEqual([1, ...Array(n).fill(1), 2]);
      expect(r.tf.selectedIndex).toBe(n); // the newest copy is the selected one
      expect(r.tf.selectedByBuffer).toBe(true);
      expect(r.hist(r.t.id).sizes.undo).toBe(n);
    }
    r.undo();
    expect(tags(r.t)).toEqual([1, 1, 1, 2]);
    expect(r.tf.selectedByBuffer).toBe(false); // undo made the selection (none) the author's
    r.redo();
    expect(tags(r.t)).toEqual([1, 1, 1, 1, 2]);
  });

  it('a word the author selected with a tap is replaced, also one that the clipboard had selected before the tap', () => {
    const r = rig({ items: [ink(1), ink(2)] });
    r.tap(50);
    r.ctl.copy();
    r.tap(115);
    r.ctl.paste();
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 1, 1, 2]);
    r.tap(170); // the author taps the word 1 (the first copy): it is selected now by the author
    expect(r.tf.selectedIndex).toBe(1);
    expect(r.tf.selectedByBuffer).toBe(false);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 1, 1, 2]); // replaced, not added
    expect(r.tf.selectedByBuffer).toBe(true);
    // a tap on the very word the clipboard selected takes the selection off, the next tap selects it as the author's
    r.tap(170);
    expect(r.tf.selectedIndex).toBeNull();
    r.tap(170);
    expect(r.tf.selectedIndex).toBe(1);
    expect(r.tf.selectedByBuffer).toBe(false);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 1, 1, 2]);
  });

  it('after a paste the mark is gone with any other action: writing a word, typing, deleting, a new focus', () => {
    const r = rig({ items: [ink(1), ink(2), ink(3)] });
    r.tap(50);
    r.ctl.copy();
    r.tap(115);
    r.ctl.paste();
    expect(r.tf.selectedByBuffer).toBe(true);
    r.keys('ab'); // typing over the selected word
    r.ctl.paste(); // the typed word ends first and replaces the selected one: nothing is selected, the entry goes after it
    expect(tags(r.t)).toEqual([1, 'ab', 1, 2, 3]);
    r.tf.deleteSelected(); // deletes the pasted word (it is selected by the clipboard)
    expect(tags(r.t)).toEqual([1, 'ab', 2, 3]);
    expect(r.tf.selectedByBuffer).toBe(false);
    r.ctl.paste(); // the cursor was left where the word was
    expect(tags(r.t)).toEqual([1, 'ab', 1, 2, 3]);
    expect(r.tf.selectedByBuffer).toBe(true);
    r.focusOn(r.t);
    expect(r.tf.selectedIndex).toBeNull();
    expect(r.tf.selectedByBuffer).toBe(false);
  });

  it('into another block of the same page, another page and after a restart: the very same word', async () => {
    const r = rig();
    r.tap(X[1]!);
    r.ctl.copy();
    const original = r.t.items[1] as InkGlyph;
    await settle();
    r.focusOn(r.t2);
    r.ctl.paste();
    expect(r.t2.items).toHaveLength(2); // the cursor was at the end of 'zz'
    expect(r.t2.items[1]).toEqual(original);
    expect(r.hist(r.t2.id).sizes.undo).toBe(1);
    expect(r.hist(r.t.id).sizes.undo).toBe(0);
    r.focusOn(r.tB, r.pageB);
    r.ctl.paste();
    expect(tags(r.tB)).toEqual(['one', 'two', 2]);
    expect(r.tB.items[2]).toEqual(original);
    expect(r.page.find(r.t.id)).toBe(r.t); // the source page is untouched
    // a restart: another controller on the same storage
    const again = r.restarted();
    expect(again.entry).toBeNull();
    await again.load();
    expect(again.entry?.kind).toBe('flow-items');
    r.focusOn(r.tB, r.pageB);
    r.tap(25); // select 'one'
    again.paste();
    expect(r.tB.items[0]).toEqual(original);
    expect(tags(r.tB)).toEqual([2, 'two', 2]);
  });

  it('a typed word is pasted as a typed word', () => {
    const r = rig({ items: [typedWord('hello'), ink(2)] });
    r.tap(30);
    r.ctl.copy();
    r.focusOn(r.tB, r.pageB);
    r.ctl.paste();
    expect(tags(r.tB)).toEqual(['one', 'two', 'hello']);
  });

  it('a block that was not read is not edited: a toast, nothing changes', async () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy();
    await settle();
    const broken = new TextObject({ id: 'bad', bounds: { x: 0, y: 0, w: 480, h: 48 }, z: 1, updatedAt: 1, broken: 'damaged' }, () => 1, measure);
    const ctl = new ClipboardController({ ...r.host, text: () => ({ obj: broken, selected: null, selectedByBuffer: false, cursor: 0 }) }, r.store, { system: null, now: r.now });
    await ctl.load();
    expect(ctl.canPaste).toBe(true);
    ctl.paste();
    expect(r.toasts).toEqual(['Блок не прочитался и открыт только для просмотра']);
    expect(broken.items).toEqual([]);
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('wrapping: a handwritten word is never split (К-15)', () => {
  it('a pasted word that does not fit the line goes whole to the next line; the block grows by a line', () => {
    const r = rig({ items: [ink(1), ink(2), ink(3), ink(4)] }); // 8..450 of a 480 block (right edge 472)
    expect(r.t.layout.lines).toBe(1);
    r.tap(X[0]!);
    r.ctl.copy();
    r.focusOn(r.t);
    r.ctl.paste(); // at the end: 450 + 14 + 100 does not fit
    expect(r.t.items).toHaveLength(5);
    expect(r.t.layout.lines).toBe(2);
    expect(r.t.layout.placed[4]).toEqual({ x: 8, line: 1 });
    expect(r.t.bounds.h).toBe(2 * LINE_HEIGHT);
    const w = r.t.items[4] as InkGlyph;
    expect(w.strokes).toHaveLength(2); // all its strokes together
    expect(r.t.layout.placed[3]!.line).toBe(0); // the words before it stay where they were
    r.undo();
    expect(r.t.layout.lines).toBe(1);
    expect(r.t.bounds.h).toBe(LINE_HEIGHT);
  });

  it('a word wider than the block starts a line of its own and is not cut', () => {
    const r = rig({ items: [ink(1, 300)], w: 200 });
    r.tap(100);
    r.ctl.copy();
    r.focusOn(r.t);
    r.ctl.paste();
    expect(r.t.layout.placed.map((p) => p.line)).toEqual([0, 1]);
    expect((r.t.items[1] as InkGlyph).width).toBe(300);
  });
});

describe('duplicate', () => {
  it('three times in a row: the original and three copies side by side, each duplicate made from the selected copy and put right after it', () => {
    const r = rig({ items: [ink(1), ink(2)] });
    r.tap(50);
    for (const n of [1, 2, 3]) {
      r.ctl.duplicate();
      expect(tags(r.t)).toEqual([1, ...Array(n).fill(1), 2]);
      expect(r.tf.selectedIndex).toBe(n);
      expect(r.hist(r.t.id).sizes.undo).toBe(n);
    }
    r.ctl.paste(); // and "Вставить" after the duplicates goes after the selected copy too
    expect(tags(r.t)).toEqual([1, 1, 1, 1, 1, 2]);
  });

  it('puts the copy right after the original, selected; the clipboard is updated; ONE history step; the original is not replaced', () => {
    const r = rig();
    r.tap(X[1]!);
    r.ctl.duplicate();
    expect(tags(r.t)).toEqual([1, 2, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.tf.selectedIndex).toBe(2);
    expect(r.t.items[2]).toEqual(r.t.items[1]);
    expect(r.t.items[2]).not.toBe(r.t.items[1]);
    expect(r.ctl.entry?.kind).toBe('flow-items');
    expect(r.writes).toHaveLength(1);
    r.undo();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    r.redo();
    expect(tags(r.t)).toEqual([1, 2, 2, 3, 4, 5]);
  });

  it('the copy of the last word of the flow goes to the end; a typed word is duplicated as typed', () => {
    const r = rig({ items: [ink(1), typedWord('ab')] });
    r.tap(8 + 100 + 14 + 5); // 'ab' is at x = 122
    expect(r.tf.selectedIndex).toBe(1);
    r.ctl.duplicate();
    expect(tags(r.t)).toEqual([1, 'ab', 'ab']);
  });

  it('with nothing selected nothing happens', () => {
    const r = rig();
    r.ctl.duplicate();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes.undo).toBe(0);
  });
});

describe('cut', () => {
  it('is ONE history step (copy + delete); the cursor stands where the word was; undo brings the word back; the clipboard keeps it', () => {
    const r = rig();
    r.tap(X[1]!);
    const word = r.t.items[1]!;
    r.ctl.cut();
    expect(tags(r.t)).toEqual([1, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.tf.selectedIndex).toBeNull();
    expect(r.tf.cursorIndex).toBe(1);
    expect(decodeFlowItems(r.ctl.entry as FlowItemsEntry)).toEqual([word]);
    expect(r.writes).toHaveLength(1);
    r.undo();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 0, redo: 1 });
    r.redo();
    expect(tags(r.t)).toEqual([1, 3, 4, 5]);
  });

  it('a cut and a paste at the cursor that stayed are two steps and give the word back where it was', () => {
    const r = rig();
    r.tap(X[1]!);
    r.ctl.cut();
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes.undo).toBe(2);
  });

  it('with nothing selected nothing happens and the clipboard stays as it was', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy();
    const e = r.ctl.entry;
    r.tap(GAP[0]!);
    r.ctl.cut();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.ctl.entry).toBe(e);
  });
});

describe('the ceiling of the page', () => {
  /** A one-line block of 160 at the very bottom of the page: a word that has to wrap would make the block taller than the page may be. */
  function atCeiling(first: FlowItem) {
    const r = rig({ items: [first, typedWord('x')], w: 160, y: MAX_PAGE_SIDE - LINE_HEIGHT });
    return r;
  }

  it('a handwritten word that would not fit is not pasted: a toast without the word, the flow, the cursor and the selection stay, no history step', () => {
    const r = atCeiling(ink(1, 60));
    r.tap(30); // word 0 (60 wide)
    r.ctl.copy();
    r.tap(8 + 60 + 14 + 10 + 20); // the gap after 'x' (10 wide, at x = 82)
    expect(r.tf.selectedIndex).toBeNull();
    const cursor = r.tf.cursorIndex;
    expect(cursor).toBe(2);
    const before = r.t.items.slice();
    r.ctl.paste(); // 8 + 60 + 14 + 10 + 14 + 60 > 152: a second line
    expect(r.toasts).toEqual(['Слово не вставлено: страница не больше C']);
    expect(r.t.items).toEqual(before);
    expect(r.tf.cursorIndex).toBe(cursor);
    expect(r.tf.selectedIndex).toBeNull();
    expect(r.hist(r.t.id).sizes).toEqual({ undo: 0, redo: 0 });
  });

  it('a typed word is named in the toast, as the keyboard names it; the selection stays', () => {
    const r = atCeiling(typedWord('hello'));
    r.tap(30);
    expect(r.tf.selectedIndex).toBe(0);
    r.ctl.copy();
    r.tap(8 + 50 + 14 + 5); // select 'x'
    expect(r.tf.selectedIndex).toBe(1);
    r.ctl.duplicate(); // a copy of 'x' only: fits
    expect(tags(r.t)).toEqual(['hello', 'x', 'x']);
    r.toasts.length = 0;
    r.tap(30);
    r.ctl.copy();
    r.focusOn(r.t);
    r.ctl.paste(); // 'hello' after 'x', 'x': does not fit
    expect(r.toasts).toEqual(['Слово «hello» не вставлено: страница не больше C']);
    expect(tags(r.t)).toEqual(['hello', 'x', 'x']);
  });

  it('a replacement of the selected word by a wider one is refused the same way', () => {
    const r = atCeiling(ink(1, 60));
    r.tap(30);
    r.ctl.copy();
    r.tap(8 + 60 + 14 + 5); // select 'x'
    r.ctl.paste(); // 'x' (10) replaced by 60: 8 + 60 + 14 + 60 = 142 <= 152, fits
    expect(r.toasts).toEqual([]);
    expect(tags(r.t)).toEqual([1, 1]);
    // now the same on a block with no room: a longer word
    const q = atCeiling(ink(1, 90));
    q.tap(40);
    q.ctl.copy();
    q.tap(8 + 90 + 14 + 5); // 'x'
    expect(q.tf.selectedIndex).toBe(1);
    q.ctl.paste(); // 8 + 90 + 14 + 90 > 152
    expect(q.toasts).toEqual(['Слово не вставлено: страница не больше C']);
    expect(tags(q.t)).toEqual([1, 'x']);
    expect(q.tf.selectedIndex).toBe(1);
    expect(q.hist(q.t.id).sizes.undo).toBe(0);
  });
});

describe('a word that is still being typed', () => {
  it('ends before "Вставить": it lands at the cursor (a step of its own), then the word goes after it (a second step)', () => {
    const r = rig({ items: [ink(1), ink(2)] });
    r.tap(50);
    r.ctl.copy();
    r.tap(115); // the cursor in the gap 1
    r.keys('abc'); // a draft, not yet in the flow
    expect(r.t.items).toHaveLength(2);
    expect(r.tf.typedText).toBe('abc');
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 'abc', 1, 2]);
    expect(r.hist(r.t.id).sizes.undo).toBe(2);
    expect(r.tf.typedText).toBe('');
    expect(r.tf.selectedIndex).toBe(2);
    r.undo(); // only the paste
    expect(tags(r.t)).toEqual([1, 'abc', 2]);
    r.undo();
    expect(tags(r.t)).toEqual([1, 2]);
  });

  it('typed over the selected word: the typed word replaces it first, so nothing is selected and the entry is put after the new word', () => {
    const r = rig({ items: [ink(1), ink(2), ink(3)] });
    r.tap(50);
    r.ctl.copy(); // tag 1
    r.tap(170); // select word 2
    r.keys('xy'); // a replacement is typed
    expect(r.tf.selectedIndex).toBe(1);
    r.ctl.paste();
    expect(tags(r.t)).toEqual([1, 'xy', 1, 3]); // 'xy' in place of the word 2, the entry after it: nothing was replaced twice
    expect(r.hist(r.t.id).sizes.undo).toBe(2);
  });

  it('copy, cut and duplicate end it first and then find nothing selected: the typed word is in, the clipboard and the flow are otherwise as they were', () => {
    for (const cmd of ['copy', 'cut', 'duplicate'] as const) {
      const r = rig({ items: [ink(1), ink(2), ink(3)] });
      r.tap(50);
      r.ctl.copy();
      const e = r.ctl.entry;
      r.tap(170);
      r.keys('xy');
      r.ctl[cmd]();
      expect(tags(r.t)).toEqual([1, 'xy', 3]);
      expect(r.hist(r.t.id).sizes.undo).toBe(1);
      expect(r.ctl.entry).toBe(e);
      expect(r.tf.selectedIndex).toBeNull();
      expect(r.tf.cursorIndex).toBe(2); // after the typed word
      r.ctl.paste(); // and "Вставить" puts the entry right after it
      expect(tags(r.t)).toEqual([1, 'xy', 1, 3]);
    }
  });
});

describe('the "Вставить" button and the panels', () => {
  it('words: only in text focus; blocks only outside focus; strokes only in canvas focus', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy();
    const e = r.ctl.entry;
    expect(r.ctl.canPaste).toBe(true); // text focus
    r.state.focus = 'page';
    expect(r.ctl.canPaste).toBe(false);
    r.state.focus = 'canvas';
    expect(r.ctl.canPaste).toBe(false);
    expect(pasteAvailable(e, 'text')).toBe(true);
    expect(pasteAvailable(e, 'page')).toBe(false);
    expect(pasteAvailable(e, 'canvas')).toBe(false);
    expect(pasteAvailable(null, 'text')).toBe(false);
    const block = blocksEntry([r.t], 'p1', 1)!;
    const strokes = canvasItemsEntry([{ kind: STROKE_KIND, items: [ink(1).strokes[0]!] }], 'p1', 'c', 1)!;
    expect(pasteAvailable(block, 'text')).toBe(false);
    expect(pasteAvailable(strokes, 'text')).toBe(false);
    expect(pasteAvailable(block, 'page')).toBe(true);
    expect(pasteAvailable(strokes, 'canvas')).toBe(true);
    // a refused click on a hidden button pastes nothing
    for (const f of ['page', 'canvas'] as const) {
      r.state.focus = f;
      r.ctl.paste();
    }
    r.state.focus = 'text';
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes.undo).toBe(0);
  });

  it('a block or strokes in the clipboard do not paste into a text block', () => {
    const r = rig();
    const rt = { ...r.host, focusKind: () => r.state.focus, selected: () => r.t };
    const ctl = new ClipboardController(rt, r.store, { system: null, now: r.now });
    r.state.focus = 'page';
    ctl.copy();
    r.state.focus = 'text';
    expect(ctl.canPaste).toBe(false);
    ctl.paste();
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
  });

  /** A fake of the DOM good enough for the panels. */
  function fakeNode() {
    const cls = new Set<string>();
    const node = {
      className: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      children: [] as unknown[],
      classList: {
        add: (c: string) => void cls.add(c),
        toggle: (c: string, f?: boolean) => void ((f ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)),
        contains: (c: string) => cls.has(c),
      },
      setAttribute() {},
      addEventListener(_t: string, f: () => void) {
        (node as { onclick?: () => void }).onclick = f;
      },
      appendChild(c: unknown) {
        node.children.push(c);
        return c;
      },
      getBoundingClientRect: () => ({ height: 0, top: 0 }),
    };
    return node;
  }
  type Node = ReturnType<typeof fakeNode>;

  it('the text panel has "Копировать", "Вырезать", "Дублировать" next to "Удалить слово", on while a word is selected; its "Вставить" is shown in text mode only', () => {
    vi.stubGlobal('document', { createElement: () => fakeNode() });
    const [pen, page, text] = [fakeNode(), fakeNode(), fakeNode()];
    const calls: string[] = [];
    const act = (n: string) => () => void calls.push(n);
    const bars = new Toolbars(initialTools(), pen as never, page as never, text as never, () => {}, {
      undo: act('undo'),
      redo: act('redo'),
      deleteWord: act('delete'),
      copy: act('copy'),
      cut: act('cut'),
      duplicate: act('duplicate'),
      keyboard: act('keyboard'),
      selectAll: act('selectAll'),
      paste: act('paste'),
    });
    const kids = text.children as (Node & { onclick?: () => void })[];
    const by = (label: string) => kids.find((c) => c.textContent === label)!;
    expect(kids.map((c) => c.textContent).filter((l) => l)).toEqual(['Пишите в зоне ввода', 'Клавиатура', 'Копировать', 'Вырезать', 'Дублировать', 'Удалить слово', 'Вставить', 'Отменить', 'Повторить']);
    bars.update('text', true, false, false, false, false, false);
    for (const l of ['Копировать', 'Вырезать', 'Дублировать', 'Удалить слово']) expect(by(l).disabled).toBe(true);
    expect(by('Вставить').classList.contains('hidden')).toBe(true);
    bars.update('text', true, false, false, true, false, true);
    for (const l of ['Копировать', 'Вырезать', 'Дублировать', 'Удалить слово']) expect(by(l).disabled).toBe(false);
    expect(by('Вставить').classList.contains('hidden')).toBe(false);
    for (const l of ['Копировать', 'Вырезать', 'Дублировать', 'Вставить']) by(l).onclick!();
    expect(calls).toEqual(['copy', 'cut', 'duplicate', 'paste']);
    // the other panels' "Вставить" stay hidden in text mode and this one in the other modes
    const hidden = (bar: Node) => (bar.children as Node[]).find((c) => c.textContent === 'Вставить')!.classList.contains('hidden');
    expect([hidden(pen), hidden(page), hidden(text)]).toEqual([true, true, false]);
    bars.update('canvas', true, false, false, false, false, true);
    expect([hidden(pen), hidden(page), hidden(text)]).toEqual([false, true, true]);
    bars.update('page', true, false, false, false, false, true);
    expect([hidden(pen), hidden(page), hidden(text)]).toEqual([true, false, true]);
  });
});

// ---------- the keys ----------

function key(k: string, m: Partial<Pick<KeyLike, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'target'>> = { metaKey: true }): KeyLike & { prevented: number } {
  const e = { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m, prevented: 0, preventDefault() { e.prevented++; } };
  return e;
}

describe('keys Cmd/Ctrl + C, X, V, D in text focus', () => {
  it('work on the selected word from the keyboard field, and the browser does not do its own', () => {
    const r = rig();
    r.tap(X[1]!);
    /** The keys arrive from the hidden keyboard field. */
    const field = (k: string, m: Partial<Pick<KeyLike, 'metaKey' | 'ctrlKey'>> = { metaKey: true }) => key(k, { ...m, target: r.typingField as unknown as EventTarget });
    const c = field('c');
    expect(r.ctl.key(c)).toBe(true);
    expect(c.prevented).toBe(1);
    expect(r.ctl.entry?.kind).toBe('flow-items');
    r.tap(GAP[2]!); // the cursor in the gap 3
    const v = field('v', { ctrlKey: true });
    expect(r.ctl.key(v)).toBe(true);
    expect(v.prevented).toBe(1);
    expect(tags(r.t)).toEqual([1, 2, 3, 2, 4, 5]);
    expect(r.tf.selectedIndex).toBe(3);
    const d = field('d');
    expect(r.ctl.key(d)).toBe(true);
    expect(d.prevented).toBe(1);
    expect(tags(r.t)).toEqual([1, 2, 3, 2, 2, 4, 5]);
    const before = r.hist(r.t.id).sizes.undo;
    const x = field('x');
    expect(r.ctl.key(x)).toBe(true);
    expect(x.prevented).toBe(1);
    expect(r.hist(r.t.id).sizes.undo).toBe(before + 1);
    expect(tags(r.t)).toEqual([1, 2, 3, 2, 4, 5]);
  });

  it('they work from anywhere in the page that is not a field too (the focus left the field)', () => {
    const r = rig();
    r.tap(X[0]!);
    const e = key('c', { metaKey: true, target: null });
    expect(r.ctl.key(e)).toBe(true);
    expect(e.prevented).toBe(1);
    expect(r.ctl.entry?.kind).toBe('flow-items');
  });

  it('with nothing to do they are still stopped for the browser: Cmd+V never types the system clipboard into the field of the word', () => {
    const r = rig();
    for (const k of ['v', 'c', 'x', 'd']) {
      const e = key(k, { metaKey: true, target: r.typingField as unknown as EventTarget });
      expect(r.ctl.key(e)).toBe(false); // nothing selected, nothing in the clipboard: no command was carried out
      expect(e.prevented).toBe(1); // but the browser's own is stopped
    }
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes.undo).toBe(0);
    expect(r.ctl.entry).toBeNull();
    expect(r.field.value).toBe(S);
  });

  it('a field of a dialog and a held key are not touched', () => {
    const r = rig();
    r.tap(X[0]!);
    const dialog = key('c', { metaKey: true, target: { tagName: 'INPUT' } as unknown as EventTarget });
    expect(r.ctl.key(dialog)).toBe(false);
    expect(dialog.prevented).toBe(0);
    expect(r.ctl.entry).toBeNull();
    const area = key('v', { metaKey: true, target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget });
    expect(r.ctl.key(area)).toBe(false);
    expect(area.prevented).toBe(0);
    const heldInDialog = key('c', { metaKey: true, repeat: true, target: { tagName: 'INPUT' } as unknown as EventTarget });
    expect(r.ctl.key(heldInDialog)).toBe(false);
    expect(heldInDialog.prevented).toBe(0);
    expect(r.ctl.entry).toBeNull();
    const composing = key('c', { metaKey: true, isComposing: true, target: r.typingField as unknown as EventTarget });
    expect(r.ctl.key(composing)).toBe(false);
    expect(composing.prevented).toBe(0);
    expect(r.ctl.key(key('c', { metaKey: true, target: r.typingField as unknown as EventTarget }))).toBe(true);
  });

  it('a held key does nothing but is stopped for the browser, so that no repeat can type the system clipboard into the field of the word', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy();
    const e = r.ctl.entry;
    r.tap(GAP[1]!);
    for (const k of ['v', 'c', 'x', 'd']) {
      for (const target of [r.typingField as unknown as EventTarget, null]) {
        const held = key(k, { metaKey: true, repeat: true, target });
        expect(r.ctl.key(held)).toBe(false); // no command
        expect(held.prevented).toBe(1); // but not the browser's own either
      }
    }
    expect(tags(r.t)).toEqual([1, 2, 3, 4, 5]);
    expect(r.hist(r.t.id).sizes.undo).toBe(0);
    expect(r.ctl.entry).toBe(e);
    expect(r.field.value).toBe(S);
    // held letters and other combinations still type as before
    for (const k of ['a', ' ', 'Backspace', 'Enter']) {
      const held = key(k, { repeat: true, target: r.typingField as unknown as EventTarget });
      expect(r.ctl.key(held)).toBe(false);
      expect(held.prevented).toBe(0);
    }
    const heldShift = key('v', { metaKey: true, shiftKey: true, repeat: true, target: r.typingField as unknown as EventTarget });
    r.ctl.key(heldShift);
    expect(heldShift.prevented).toBe(0);
    // outside text focus a held key is left alone as before
    r.state.focus = 'page';
    const heldPage = key('v', { metaKey: true, repeat: true });
    expect(r.ctl.key(heldPage)).toBe(false);
    expect(heldPage.prevented).toBe(0);
  });

  it('typing is not touched: letters, space, Enter, Backspace, other modifiers', () => {
    const r = rig();
    r.tap(X[0]!);
    r.ctl.copy();
    const e = r.ctl.entry;
    for (const k of ['c', 'v', 'x', 'd', ' ', 'Enter', 'Backspace', 'a', 'Tab']) {
      const plain = key(k, { target: r.typingField as unknown as EventTarget }); // no Cmd and no Ctrl
      expect(r.ctl.key(plain)).toBe(false);
      expect(plain.prevented).toBe(0);
    }
    for (const k of ['c', 'v', 'x', 'd']) {
      for (const m of [{ metaKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { metaKey: true, ctrlKey: true }]) {
        const odd = key(k, { ...m, target: r.typingField as unknown as EventTarget });
        expect(r.ctl.key(odd)).toBe(false);
        expect(odd.prevented).toBe(0);
      }
    }
    expect(commandOfKey({ key: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBeNull();
    expect(commandOfKey({ key: ' ', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })).toBeNull();
    expect(r.ctl.entry).toBe(e);
    // and the field still types
    r.tap(GAP[0]!);
    r.keys('go ');
    expect(tags(r.t)).toEqual([1, 'go', 2, 3, 4, 5]);
    r.keys('x');
    r.tf.finishTyping();
    expect(tags(r.t)).toEqual([1, 'go', 'x', 2, 3, 4, 5]);
  });
});

// ---------- the system clipboard ----------

describe('the word in the system clipboard', () => {
  it('a handwritten word: the picture only; a typed word: the picture and its text, in the same item', async () => {
    const r = rig({ items: [ink(1), typedWord('hello world')] });
    r.tap(50);
    r.ctl.copy();
    expect(r.writes).toHaveLength(1);
    expect(Object.keys(r.writes[0]!.types)).toEqual(['image/png']);
    r.tap(8 + 100 + 14 + 10);
    expect(r.tf.selectedIndex).toBe(1);
    r.ctl.copy();
    expect(r.writes).toHaveLength(2);
    expect(Object.keys(r.writes[1]!.types)).toEqual(['image/png', 'text/plain']);
    const text = await r.writes[1]!.types['text/plain']!;
    expect(text.type).toBe('text/plain');
    expect(await text.text()).toBe('hello world');
    expect((await r.writes[1]!.types['image/png']!).type).toBe('image/png');
    await settle();
    expect(r.ctl.diagLine()).toContain('и текст');
    r.tap(50);
    r.ctl.copy();
    await settle();
    expect(r.ctl.diagLine()).not.toContain('и текст');
  });

  it('no API or a refusal: nothing is shown, the application clipboard works, the reason is in the line of the diagnostics', async () => {
    const r = rig();
    const noApi = new ClipboardController(r.host, r.store, { system: null, wordsPicture: r.wordsPicture, now: r.now });
    r.tap(X[0]!);
    expect(noApi.copy()).toBe(true);
    await settle();
    expect(noApi.diagLine()).toContain('в системный буфер не записан');
    expect(noApi.entry?.kind).toBe('flow-items');
    const refusing = new ClipboardController(r.host, r.store, { system: { write: async () => Promise.reject(new Error('NotAllowedError')), item: (types) => ({ types }) }, wordsPicture: r.wordsPicture, now: r.now });
    refusing.copy();
    await settle();
    expect(refusing.diagLine()).toContain('NotAllowedError');
    expect(r.toasts).toEqual([]);
  });

  it('the text of the words: typed ones only, separated by a space', () => {
    expect(wordsPlainText([ink(1)])).toBeNull();
    expect(wordsPlainText([typedWord('a')])).toBe('a');
    expect(wordsPlainText([ink(1), typedWord('a'), typedWord('b')])).toBe('a b');
  });

  it('the size: as for strokes, twice, a white margin of 8 px, the longer side at most 2048', () => {
    expect(ITEMS_PNG_MARGIN).toBe(8);
    expect(itemsPngSize(100, LINE_HEIGHT, 1)).toEqual({ width: 216, height: 112, scale: 2 });
    expect(itemsPngSize(5000, LINE_HEIGHT, 1).width).toBe(2048);
  });

  /** A canvas that records what is drawn into it. */
  function recorder() {
    const calls: { name: string; args: unknown[] }[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? (...args: unknown[]) => void calls.push({ name: k, args }) : undefined), set: (_t, k, v) => (calls.push({ name: `set:${String(k)}`, args: [v] }), true) }) as unknown as CanvasRenderingContext2D;
    const made: { width: number; height: number; alpha?: boolean }[] = [];
    const env = {
      now: () => 0,
      createCanvas: (width: number, height: number): SnapshotCanvas => {
        const c = { width, height } as { width: number; height: number; alpha?: boolean };
        made.push(c);
        return {
          get width() {
            return c.width;
          },
          set width(v: number) {
            c.width = v;
          },
          get height() {
            return c.height;
          },
          set height(v: number) {
            c.height = v;
          },
          getContext: (_t: string, o?: CanvasRenderingContext2DSettings) => ((c.alpha = o?.alpha), ctx),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1])], { type: 'image/png' })),
        } as SnapshotCanvas;
      },
    };
    return { calls, made, env };
  }

  it('the words are drawn alone, on white, in one row, into a canvas of its own that is released: strokes of a handwritten word, the text of a typed one', async () => {
    const { calls, made, env } = recorder();
    const items = [ink(1), typedWord('hi'), ink(2, 60)];
    const widthOf = (it: FlowItem) => (it.type === 'ink' ? it.width : 20);
    const p = await wordsPng(items, widthOf, env);
    const total = 100 + 20 + 60 + 2 * SPACE_WIDTH;
    expect(p.blob.type).toBe('image/png');
    expect(p.width).toBe(Math.round(total * 2) + 2 * ITEMS_PNG_MARGIN);
    expect(p.height).toBe(Math.round(LINE_HEIGHT * 2) + 2 * ITEMS_PNG_MARGIN);
    expect(made[0]!.alpha).toBe(false); // opaque
    expect(calls.find((c) => c.name === 'set:fillStyle')!.args[0]).toBe('#ffffff');
    expect(calls.find((c) => c.name === 'fillRect')!.args).toEqual([0, 0, p.width, p.height]); // white first
    expect(calls.filter((c) => c.name === 'fill')).toHaveLength(4); // one fill per stroke: 2 + 2
    const text = calls.filter((c) => c.name === 'fillText');
    expect(text).toHaveLength(1);
    expect(text[0]!.args[0]).toBe('hi');
    // the baseline of the line: the typed word is moved to it (margin + BASELINE × 2), after the first word and a space
    const move = calls.find((c) => c.name === 'translate')!;
    expect(move.args).toEqual([ITEMS_PNG_MARGIN + (100 + SPACE_WIDTH) * 2, ITEMS_PNG_MARGIN + BASELINE * 2]);
    expect(made.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it('no words, no picture: a rejection the controller turns into a line of the diagnostics', async () => {
    await expect(wordsPng([], () => 0)).rejects.toThrow();
  });
});

describe('the record of words on the device', () => {
  it('survives a restart and a change of page; an unknown value reads as empty', async () => {
    const kv = new Map<string, unknown>();
    const e = flowItemsEntry([ink(1), typedWord('ab')], 'p1', 'b1', 5)!;
    await new ClipboardStore(async () => memoryMeta(kv)).save(e);
    expect(kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    expect(await new ClipboardStore(async () => memoryMeta(kv)).load()).toEqual(e);
    kv.set(MetaKey.clipboard, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer);
    expect(await new ClipboardStore(async () => memoryMeta(kv)).load()).toBeNull();
  });
});
