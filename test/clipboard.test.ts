// Step 10.1: the clipboard of the app (Р-10.1, М-31) — the record built on the object interface, paste of
// blocks (new ids, z on top, bytes the same, saving), the record on the device, the place of the paste,
// one history step per command, the PNG into the system clipboard and the keys.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardController, commandOfKey, pasteAvailable, type ClipboardHost, type KeyLike } from '../src/app/clipboardController';
import { ClipboardStore } from '../src/app/clipboardStore';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import type { SnapshotCanvas } from '../src/app/snapshot';
import { BLOCK_PNG_MAX_SIDE, blockPng, blockPngSize, copyToSystem, type SystemClipboardEnv } from '../src/app/systemClipboard';
import { MetaKey } from '../src/app/storage';
import { readWbpage, writeWbpage } from '../src/format/wbpage';
import type { Stroke } from '../src/ink/stroke';
import { CLIPBOARD_VERSION, PASTE_OFFSET, blocksEntry, decodeEntry, encodeEntry, pastePosition } from '../src/model/clipboard';
import { appendWord, pasteBlocks } from '../src/model/edits';
import { History, type Command } from '../src/model/history';
import { normalizeWord } from '../src/model/inkNormalize';
import { registerObjectKind, unregisterObjectKind } from '../src/model/objectKinds';
import { Page, type Block } from '../src/model/page';
import { inkRefFor, type IndexFragment, type ObjectRecord, type PageObject, type SerializedObject } from '../src/model/pageObject';
import type { InkGlyph } from '../src/model/textFlow';
import type { Rect, Vec } from '../src/view/camera';
import { memoryMeta, settle } from './helpers/fakeShow';
import { word } from './helpers/handwriting';

const glyph = (w = 'ono'): InkGlyph => normalizeWord(word(w), { baseline: 150, xHeight: 50 })!.glyph;

const stroke = (x: number, y: number, n = 3): Stroke => ({
  tool: 0,
  color: 0x1d1d1fff,
  width: 2,
  quantStep: 1 / 16,
  points: Array.from({ length: n }, (_, i) => ({ x: x + i * 3.3, y: y + i * 1.7, pressure: 0.5, t: i * 8 })),
});

function setup() {
  let t = 1000;
  const clock = () => (t += 1);
  let n = 0;
  const page = new Page({ pageId: 'p1', projectId: 'pr', title: 't' }, clock, () => `id${n++}`);
  const a = page.addCanvas({ x: 100, y: 100, w: 640, h: 420 })!;
  a.setStrokes([stroke(10, 10), stroke(200, 100), stroke(400.125, 300.5)]);
  const txt = page.addText({ x: 900, y: 100 })!;
  appendWord(page, txt, glyph('ono'));
  appendWord(page, txt, glyph('dolly'));
  return { page, a, txt, clock, now: () => t };
}

const bytesOf = (o: PageObject) => o.serialize();
const AT: Vec = { x: 3000, y: 2000 };

// ---------- the record and the paste of blocks ----------

describe('paste of a block (model)', () => {
  it('a canvas block: new id, z on top, updatedAt now, content byte for byte the same, the original untouched', () => {
    const { page, a, now } = setup();
    const entry = blocksEntry([a], page.pageId, now())!;
    const before = bytesOf(a);
    const top = Math.max(...page.objects.map((o) => o.z));
    const r = pasteBlocks(page, entry, AT)!;
    const p = r.objs[0]!;
    expect(r.objs).toHaveLength(1);
    expect(p.id).not.toBe(a.id);
    expect(page.objects.filter((o) => o.id === a.id)).toHaveLength(1);
    expect(p.z).toBeGreaterThan(top);
    expect(p.updatedAt).toBeGreaterThanOrEqual(now() - 5);
    expect(p.bounds).toEqual({ x: AT.x, y: AT.y, w: 640, h: 420 });
    const s = bytesOf(p);
    expect(s.ink).toEqual(before.ink);
    expect(s.record.contentHash).toBe(before.record.contentHash);
    expect(s.record.inkRef).toBe(inkRefFor(p.id)); // the reference to the id inside the record is the new one
    expect(p.kind).toBe('canvas');
    expect(bytesOf(a)).toEqual(before);
    expect(page.live).toContain(p);
  });

  it('a text block: the flow and the ink are the same bytes, the references carry the new id', () => {
    const { page, txt, now } = setup();
    const entry = blocksEntry([txt], page.pageId, now())!;
    const before = bytesOf(txt);
    const p = pasteBlocks(page, entry, AT)!.objs[0]!;
    expect(p.kind).toBe('text');
    expect(p.id).not.toBe(txt.id);
    const s = bytesOf(p);
    expect(s.ink).toEqual(before.ink);
    expect(s.flow).toEqual(before.flow);
    expect(s.record.contentHash).toBe(before.record.contentHash);
    expect(s.record.flowRef).toBe(`objects/${p.id}.flow.json`);
    expect(s.record.flowRef).not.toContain(txt.id);
    expect((p as Extract<Block, { kind: 'text' }>).items).toHaveLength(2);
  });

  it('the record is a copy: later edits of the original do not reach it', () => {
    const { page, a, now } = setup();
    const entry = blocksEntry([a], page.pageId, now())!;
    const hash = a.contentHash;
    a.addStroke(stroke(5, 5));
    expect(a.contentHash).not.toBe(hash);
    expect(pasteBlocks(page, entry, AT)!.objs[0]!.contentHash).toBe(hash);
  });

  it('a deleted (tombstone) block is not copied, and not pasted from a record that holds one', () => {
    const { page, a, now } = setup();
    page.deleteObject(a);
    expect(blocksEntry([a], page.pageId, now())).toBeNull();
    page.restoreObject(a);
    const entry = blocksEntry([a], page.pageId, now())!;
    entry.objects[0]!.record.deletedAt = 5;
    expect(pasteBlocks(page, entry, AT)).toBeNull();
    expect(page.objects).toHaveLength(2);
  });

  it('the page with a pasted block is saved and opened again (.wbpage): the same ids, bytes and z', async () => {
    const { page, a, txt, now } = setup();
    const c = pasteBlocks(page, blocksEntry([a], page.pageId, now())!, AT)!.objs[0]!;
    const t = pasteBlocks(page, blocksEntry([txt], page.pageId, now())!, { x: 3000, y: 3000 })!.objs[0]!;
    const opened = Page.fromStored(await readWbpage(writeWbpage(page.toStored())));
    expect(opened.objects.map((o) => o.id)).toEqual(page.objects.map((o) => o.id));
    for (const o of [c, t]) {
      const q = opened.find(o.id)!;
      expect(q.z).toBe(o.z);
      expect(q.bounds).toEqual(o.bounds);
      expect(q.contentHash).toBe(o.contentHash);
      expect(bytesOf(q).ink).toEqual(bytesOf(o).ink);
    }
    expect(bytesOf(opened.find(t.id)!).flow).toEqual(bytesOf(t).flow);
  });

  it('does not paste what would push the page past the ceiling: nothing changes', () => {
    const { page, a, now } = setup();
    const entry = blocksEntry([a], page.pageId, now())!;
    const n = page.objects.length;
    expect(pasteBlocks(page, entry, { x: 30_000, y: 0 })).toBeNull();
    expect(page.objects).toHaveLength(n);
  });
});

/** An object of a kind the clipboard has never heard of, implementing only the object interface. */
class FakeObject implements PageObject {
  readonly kind = 'link' as const;
  readonly deletedAt: number | undefined = undefined;
  constructor(
    readonly id: string,
    private b: Rect,
    public z: number,
    readonly payload: Uint8Array,
    readonly updatedAt = 1,
  ) {}
  get bounds(): Rect {
    return this.b;
  }
  get deleted(): boolean {
    return this.deletedAt !== undefined;
  }
  get contentHash(): string {
    return `h${this.payload.length}`;
  }
  render(): number {
    return 0;
  }
  hitTest(): boolean {
    return false;
  }
  indexFragments(): IndexFragment[] {
    return [];
  }
  record(): ObjectRecord {
    return { id: this.id, kind: this.kind, bounds: { ...this.b }, z: this.z, updatedAt: this.updatedAt, contentHash: this.contentHash, inkRef: inkRefFor(this.id) };
  }
  serialize(): SerializedObject {
    return { record: this.record(), ink: this.payload };
  }
  markDeleted(): void {}
  restore(): void {}
  setBounds(r: Rect): void {
    this.b = r;
  }
  encode(): Uint8Array {
    return this.payload;
  }
}

describe('the clipboard goes through the object interface (Р-6.5)', () => {
  beforeEach(() => registerObjectKind('link', (r, blobs) => new FakeObject(r.id, r.bounds, r.z, blobs.ink ?? new Uint8Array(), r.updatedAt) as unknown as Block));
  afterEach(() => unregisterObjectKind('link'));

  it('a new kind of object is copied and pasted with no change in the clipboard code: it only implements PageObject and registers its reviver', () => {
    const { page, now } = setup();
    const fake = new FakeObject('fake1', { x: 0, y: 2000, w: 300, h: 200 }, 7, new Uint8Array([9, 8, 7, 6]));
    page.adopt(fake as unknown as Block);
    const entry = blocksEntry([fake], page.pageId, now())!;
    const back = decodeEntry(encodeEntry(entry))!; // and through the bytes of the device
    const r = pasteBlocks(page, back, AT)!;
    const p = r.objs[0]! as unknown as FakeObject;
    expect(p).toBeInstanceOf(FakeObject);
    expect(p.id).not.toBe('fake1');
    expect(Array.from(p.payload)).toEqual([9, 8, 7, 6]);
    expect(p.z).toBeGreaterThan(7);
    expect(p.bounds).toEqual({ x: AT.x, y: AT.y, w: 300, h: 200 });
    expect(page.live).toContain(p as unknown as Block);
  });
});

// ---------- the bytes of the record and the device ----------

describe('the record in bytes', () => {
  it('is read back exactly; the content bytes are kept', () => {
    const { page, a, txt, now } = setup();
    const e = blocksEntry([a, txt], page.pageId, now())!;
    expect(e.version).toBe(CLIPBOARD_VERSION);
    expect(e.kind).toBe('blocks');
    expect(e.source).toEqual({ pageId: 'p1', ids: [a.id, txt.id] });
    const back = decodeEntry(encodeEntry(e))!;
    expect(back).toEqual(e);
  });

  function withHeader(e: ReturnType<typeof blocksEntry>, patch: (h: Record<string, unknown>) => void): Uint8Array {
    const bytes = encodeEntry(e!);
    const len = new DataView(bytes.buffer).getUint32(4);
    const h = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))) as Record<string, unknown>;
    patch(h);
    const head = new TextEncoder().encode(JSON.stringify(h));
    const out = new Uint8Array(8 + head.length + bytes.length - 8 - len);
    out.set(bytes.subarray(0, 4), 0);
    new DataView(out.buffer).setUint32(4, head.length);
    out.set(head, 8);
    out.set(bytes.subarray(8 + len), 8 + head.length);
    return out;
  }

  it('an unknown version, a kind not implemented yet, damaged or foreign bytes read as an empty clipboard', () => {
    const { page, a, now } = setup();
    const e = blocksEntry([a], page.pageId, now());
    expect(decodeEntry(withHeader(e, () => {}))).not.toBeNull(); // the helper itself is faithful
    expect(decodeEntry(withHeader(e, (h) => (h.version = CLIPBOARD_VERSION + 1)))).toBeNull();
    expect(decodeEntry(withHeader(e, (h) => (h.version = 0)))).toBeNull();
    expect(decodeEntry(withHeader(e, (h) => (h.kind = 'canvas-items')))).toBeNull();
    expect(decodeEntry(withHeader(e, (h) => (h.kind = 'flow-items')))).toBeNull();
    expect(decodeEntry(withHeader(e, (h) => (h.objects = [])))).toBeNull();
    expect(decodeEntry(withHeader(e, (h) => ((h.objects as { ink: number }[])[0]!.ink += 1)))).toBeNull(); // length does not match
    expect(decodeEntry(withHeader(e, (h) => (((h.objects as { record: { kind: string } }[])[0]!.record.kind = 'zzz'))))).toBeNull();
    const ok = encodeEntry(e!);
    expect(decodeEntry(ok.subarray(0, ok.length - 1))).toBeNull(); // cut short
    expect(decodeEntry(new Uint8Array([...ok, 0]))).toBeNull(); // extra byte
    expect(decodeEntry(new Uint8Array(0))).toBeNull();
    expect(decodeEntry(new TextEncoder().encode('{"hello":1}'))).toBeNull();
    expect(decodeEntry(new Uint8Array(200).fill(255))).toBeNull();
    expect(decodeEntry(Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255))).toBeNull();
  });
});

describe('the clipboard on the device (IndexedDB meta)', () => {
  it('survives a restart (a new store on the same database) and a change of page', async () => {
    const { page, a, now } = setup();
    const kv = new Map<string, unknown>();
    const first = new ClipboardStore(async () => memoryMeta(kv));
    await first.save(blocksEntry([a], page.pageId, now())!);
    expect(kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    const second = new ClipboardStore(async () => memoryMeta(kv)); // "restart"
    const e = (await second.load())!;
    expect(e.source).toEqual({ pageId: 'p1', ids: [a.id] });
    // the record does not know of the page it is shown on: pasted into another page it is the same block
    const other = new Page({ pageId: 'p2', projectId: 'pr', title: 'u' }, undefined, () => 'x1');
    const p = pasteBlocks(other, e, { x: 0, y: 0 })!.objs[0]!;
    expect(p.id).toBe('x1');
    expect(p.contentHash).toBe(a.contentHash);
  });

  it('an unknown version, garbage, a foreign value or a database that fails read as empty, without an error', async () => {
    const { page, a, now } = setup();
    const good = encodeEntry(blocksEntry([a], page.pageId, now())!);
    const bumped = good.slice();
    const len = new DataView(bumped.buffer).getUint32(4);
    const text = new TextDecoder().decode(bumped.subarray(8, 8 + len)).replace(`"version":${CLIPBOARD_VERSION}`, `"version":${CLIPBOARD_VERSION + 1}`);
    const head = new TextEncoder().encode(text);
    const newer = new Uint8Array(8 + head.length + bumped.length - 8 - len);
    newer.set(bumped.subarray(0, 4));
    new DataView(newer.buffer).setUint32(4, head.length);
    newer.set(head, 8);
    newer.set(bumped.subarray(8 + len), 8 + head.length);
    for (const v of [newer.buffer, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer, 'text', 42, null, undefined, { a: 1 }]) {
      const kv = new Map<string, unknown>([[MetaKey.clipboard, v]]);
      expect(await new ClipboardStore(async () => memoryMeta(kv)).load()).toBeNull();
    }
    expect(await new ClipboardStore(async () => memoryMeta(new Map([[MetaKey.clipboard, good.slice().buffer]]))).load()).not.toBeNull();
    const broken = new ClipboardStore(async () => {
      throw new Error('IndexedDB недоступна');
    });
    expect(await broken.load()).toBeNull();
  });
});

// ---------- where it is pasted ----------

describe('the place of a pasted block', () => {
  const size = { w: 400, h: 300 };
  const view: Rect = { x: 100, y: 200, w: 1000, h: 600 };
  const fits = () => true;

  it('the centre of the visible area', () => {
    expect(pastePosition(size, view, null, [], fits)).toEqual({ x: 400, y: 350 });
  });

  it('right and down from the original in sight by the constant', () => {
    expect(PASTE_OFFSET).toBe(48);
    expect(pastePosition(size, view, { x: 200, y: 300, w: 400, h: 300 }, [], fits)).toEqual({ x: 248, y: 348 });
  });

  it('a place where a block already begins is skipped along the diagonal; a ceiling refusal gives nothing', () => {
    const taken = [{ x: 400, y: 350, w: 400, h: 300 }, { x: 448, y: 398, w: 10, h: 10 }];
    expect(pastePosition(size, view, null, taken, fits)).toEqual({ x: 496, y: 446 });
    expect(pastePosition(size, view, null, [], () => false)).toBeNull();
  });
});

// ---------- the commands ----------

/** The members of the host for canvas focus (10.2) and text focus (10.3) in the tests of blocks: no canvas, no text block in focus. */
const noCanvas = {
  text: () => null,
  settleText: () => {},
  deleteWord: () => {},
  showPastedWords: () => {},
  isTypingField: () => false,
  canvas: () => null,
  itemSelection: () => null,
  sheetView: () => ({ view: { x: 0, y: 0, w: 1, h: 1 }, scale: 1 }),
  deleteItems: () => {},
  showPastedItems: () => {},
  finishPen: () => {},
};

const fakeEl = () => ({ appendChild() {}, classList: { toggle() {} }, style: {}, offsetWidth: 0, offsetHeight: 0 }) as unknown as HTMLElement;

function rig(view: Rect = { x: 0, y: 0, w: 2000, h: 1200 }) {
  const s = setup();
  const kv = new Map<string, unknown>();
  const history = new History();
  const toasts: string[] = [];
  const state = { page: s.page, focus: 'page' as 'page' | 'canvas' | 'text', view };
  const selHost: SelectHost = {
    get page() {
      return state.page;
    },
    pageCam: { x: 0, y: 0, scale: 1 },
    ceilingText: 'C',
    record: (cmd) => void (cmd && history.push(cmd)),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: () => {},
    canvasHistory: () => undefined,
    resized: () => {},
    enterFocus: () => {},
    deleted: () => {},
  };
  const tool = new SelectTool(selHost, fakeEl());
  const writes: { types: Record<string, Promise<Blob>> }[] = [];
  const system: SystemClipboardEnv = {
    write: vi.fn(async (items: unknown[]) => void writes.push(...(items as { types: Record<string, Promise<Blob>> }[]))),
    item: (types) => ({ types }),
  };
  const picture = vi.fn(async () => ({ blob: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), width: 1280, height: 840 }));
  let refreshed = 0;
  const host: ClipboardHost = {
    ...noCanvas,
    page: () => state.page,
    focusKind: () => state.focus,
    selected: () => tool.selected,
    view: () => state.view,
    deleteSelected: () => tool.deleteSelected(),
    record: (cmd: Command) => history.push(cmd),
    showPasted: (objs) => tool.select(objs[objs.length - 1] ?? null),
    toast: (m) => void toasts.push(m),
    refresh: () => void refreshed++,
    ceilingText: '20 480 × 20 480',
  };
  const store = new ClipboardStore(async () => memoryMeta(kv));
  const ctl = new ClipboardController(host, store, { system, picture, now: s.now });
  return { ...s, kv, history, toasts, state, tool, ctl, writes, system, picture, store, refreshed: () => refreshed };
}

describe('commands of the clipboard', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('copy: nothing is recorded in the history; both clipboards get the block; nothing selected: nothing happens', async () => {
    const r = rig();
    expect(r.ctl.copy()).toBe(false);
    expect(r.ctl.entry).toBeNull();
    r.tool.select(r.a);
    expect(r.ctl.copy()).toBe(true);
    expect(r.history.sizes).toEqual({ undo: 0, redo: 0 });
    expect(r.ctl.entry?.source.ids).toEqual([r.a.id]);
    expect(r.writes).toHaveLength(1);
    await settle();
    expect(r.kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    expect(r.ctl.diagLine()).toContain('PNG 1280×840');
  });

  it('paste is ONE history step; undo takes the block off, redo brings it back; the pasted block is selected', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.copy();
    const n = r.page.live.length;
    r.ctl.paste();
    expect(r.history.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.page.live).toHaveLength(n + 1);
    const p = r.tool.selected!;
    expect(p.id).not.toBe(r.a.id);
    r.history.undo();
    expect(r.page.live).toHaveLength(n);
    expect(p.deleted).toBe(true);
    r.history.redo();
    expect(r.page.live).toHaveLength(n + 1);
    expect(p.deleted).toBe(false);
  });

  it('cut is ONE history step (copy + delete); undo brings the original back; the record is kept', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.cut();
    expect(r.history.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.a.deleted).toBe(true);
    expect(r.ctl.entry).not.toBeNull();
    r.history.undo();
    expect(r.a.deleted).toBe(false);
    expect(r.history.sizes).toEqual({ undo: 0, redo: 1 });
    r.history.redo();
    expect(r.a.deleted).toBe(true);
  });

  it('a block cut away is pasted at the centre of the visible area (its original is gone), one step', () => {
    const r = rig({ x: 0, y: 0, w: 2000, h: 1200 });
    r.tool.select(r.a);
    r.ctl.cut();
    r.ctl.paste();
    expect(r.history.sizes.undo).toBe(2); // the cut and the paste
    expect(r.tool.selected!.bounds).toEqual({ x: 1000 - 320, y: 600 - 210, w: 640, h: 420 });
  });

  it('duplicate is ONE history step: a copy next to the original; the clipboard is updated too; the copy is selected', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.duplicate();
    expect(r.history.sizes).toEqual({ undo: 1, redo: 0 });
    const d = r.tool.selected!;
    expect(d.id).not.toBe(r.a.id);
    expect(d.bounds).toEqual({ x: 100 + PASTE_OFFSET, y: 100 + PASTE_OFFSET, w: 640, h: 420 });
    expect(r.ctl.entry?.source.ids).toEqual([r.a.id]);
    expect(r.writes).toHaveLength(1);
    r.history.undo();
    expect(d.deleted).toBe(true);
    expect(r.a.deleted).toBe(false);
  });

  it('a second paste of the same record does not lie exactly on the first', () => {
    const r = rig({ x: 5000, y: 5000, w: 2000, h: 1200 }); // the original is out of sight: the centre
    r.tool.select(r.a);
    r.ctl.copy();
    r.ctl.paste();
    const first = r.tool.selected!.bounds;
    r.ctl.paste();
    const second = r.tool.selected!.bounds;
    expect(first).toEqual({ x: 6000 - 320, y: 5600 - 210, w: 640, h: 420 });
    expect(second).toEqual({ x: first.x + PASTE_OFFSET, y: first.y + PASTE_OFFSET, w: 640, h: 420 });
  });

  it('"Вставить" always goes to the centre of the visible area, also when the original is in sight; on another page too', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.copy();
    r.ctl.paste(); // the original is in sight
    expect(r.tool.selected!.bounds).toMatchObject({ x: 1000 - 320, y: 600 - 210 });
    r.state.view = { x: 6000, y: 0, w: 2000, h: 1200 }; // the original is not on the screen
    r.ctl.paste();
    expect(r.tool.selected!.bounds).toMatchObject({ x: 7000 - 320, y: 600 - 210 });
    const other = new Page({ pageId: 'p2', projectId: 'pr', title: 'u' });
    r.state.page = other;
    r.state.view = { x: 0, y: 0, w: 1000, h: 800 };
    r.ctl.paste();
    expect(other.live).toHaveLength(1);
    expect(other.live[0]!.bounds).toMatchObject({ x: 500 - 320, y: 400 - 210 });
  });

  it('"Дублировать": next to the original when it is in sight, in the centre when it is not (the keys the same)', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.duplicate();
    expect(r.tool.selected!.bounds).toMatchObject({ x: 100 + PASTE_OFFSET, y: 100 + PASTE_OFFSET });
    r.tool.select(r.a);
    r.state.view = { x: 6000, y: 0, w: 2000, h: 1200 }; // the original is not on the screen
    r.ctl.duplicate();
    expect(r.tool.selected!.bounds).toMatchObject({ x: 7000 - 320, y: 600 - 210 });
    expect(r.history.sizes.undo).toBe(2); // one step each
    r.tool.select(r.a);
    r.state.view = { x: 0, y: 0, w: 2000, h: 1200 };
    r.ctl.key({ key: 'd', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {} });
    expect(r.tool.selected!.bounds).toMatchObject({ x: 100 + PASTE_OFFSET * 2, y: 100 + PASTE_OFFSET * 2 }); // the first copy lies at +48: the next step
  });

  it('past the ceiling: a toast, nothing changes (no block, no history step)', () => {
    const r = rig({ x: 20_000, y: 0, w: 2000, h: 1200 });
    r.tool.select(r.a);
    r.ctl.copy();
    const n = r.page.objects.length;
    r.ctl.paste();
    expect(r.page.objects).toHaveLength(n);
    expect(r.history.sizes).toEqual({ undo: 0, redo: 0 });
    expect(r.toasts).toEqual(['Здесь нельзя: страница не больше 20 480 × 20 480']);
  });

  it('a text block is copied, cut and pasted like a canvas', () => {
    const r = rig();
    r.tool.select(r.txt);
    r.ctl.duplicate();
    const d = r.tool.selected!;
    expect(d.kind).toBe('text');
    expect(d.contentHash).toBe(r.txt.contentHash);
  });

  it('the record is read back after a restart and pasted', async () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.copy();
    await settle();
    const again = new ClipboardController(
      {
        ...noCanvas,
        page: () => r.page,
        focusKind: () => 'page',
        selected: () => null,
        view: () => r.state.view,
        deleteSelected: () => {},
        record: (c) => r.history.push(c),
        showPasted: () => {},
        toast: () => {},
        refresh: () => {},
        ceilingText: '',
      },
      new ClipboardStore(async () => memoryMeta(r.kv)),
      { system: null, now: r.now },
    );
    expect(again.canPaste).toBe(false);
    await again.load();
    expect(again.canPaste).toBe(true);
    const n = r.page.live.length;
    again.paste();
    expect(r.page.live).toHaveLength(n + 1);
  });
});

describe('the "Вставить" button', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('is shown only with a block in the clipboard and outside focus', () => {
    const r = rig();
    expect(r.ctl.canPaste).toBe(false);
    r.tool.select(r.a);
    r.ctl.copy();
    expect(r.ctl.canPaste).toBe(true);
    r.state.focus = 'canvas';
    expect(r.ctl.canPaste).toBe(false);
    r.state.focus = 'text';
    expect(r.ctl.canPaste).toBe(false);
    r.state.focus = 'page';
    expect(r.ctl.canPaste).toBe(true);
    expect(pasteAvailable(null, 'page')).toBe(false);
    // and a refused click on a hidden button pastes nothing
    r.state.focus = 'text';
    const n = r.page.live.length;
    r.ctl.paste();
    expect(r.page.live).toHaveLength(n);
  });
});

// ---------- the system clipboard ----------

describe('the PNG in the system clipboard', () => {
  it('goes to clipboard.write at once (before any await) as image/png, and the write gets the picture', async () => {
    const writes: Record<string, Promise<Blob>>[] = [];
    const env: SystemClipboardEnv = { write: (items) => (writes.push(...(items as { types: Record<string, Promise<Blob>> }[]).map((i) => i.types)), Promise.resolve()), item: (types) => ({ types }) };
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const done = copyToSystem(async () => ({ blob, width: 10, height: 20 }), env);
    expect(writes).toHaveLength(1); // synchronously, inside the gesture
    expect(Object.keys(writes[0]!)).toEqual(['image/png']);
    expect(await writes[0]!['image/png']).toBe(blob);
    expect(await done).toEqual({ ok: true, width: 10, height: 20, bytes: 3 });
  });

  it('no API, a refusal or a picture that cannot be made: no error, the reason is returned', async () => {
    const pic = async () => ({ blob: new Blob([new Uint8Array(1)]), width: 1, height: 1 });
    expect(await copyToSystem(pic, null)).toMatchObject({ ok: false });
    expect(await copyToSystem(pic, { item: () => ({}) })).toMatchObject({ ok: false });
    const refused: SystemClipboardEnv = { write: () => Promise.reject(new DOMException('not allowed', 'NotAllowedError')), item: (t) => t };
    expect(await copyToSystem(pic, refused)).toEqual({ ok: false, reason: 'not allowed' });
    const throws: SystemClipboardEnv = {
      write: () => {
        throw new Error('boom');
      },
      item: (t) => t,
    };
    expect(await copyToSystem(pic, throws)).toEqual({ ok: false, reason: 'boom' });
    const failedPicture: SystemClipboardEnv = { write: async (items) => void (await (items[0] as Record<string, Promise<Blob>>)['image/png']), item: (t) => t };
    const r = await copyToSystem(() => Promise.reject(new Error('нет PNG')), failedPicture);
    expect(r).toMatchObject({ ok: false });
  });

  it('the controller works without the system clipboard: the application clipboard still holds the block', () => {
    vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) });
    try {
      const r = rig();
      r.tool.select(r.a);
      const ctl = new ClipboardController(
        {
          ...noCanvas,
          page: () => r.page,
          focusKind: () => 'page',
          selected: () => r.tool.selected,
          view: () => r.state.view,
          deleteSelected: () => {},
          record: () => {},
          showPasted: () => {},
          toast: () => {},
          refresh: () => {},
          ceilingText: '',
        },
        r.store,
        { system: null, now: r.now },
      );
      expect(ctl.copy()).toBe(true);
      expect(ctl.entry).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the size of the picture: 2× the block, the longer side at most BLOCK_PNG_MAX_SIDE', () => {
    expect(blockPngSize(640, 420)).toEqual({ width: 1280, height: 840, scale: 2 });
    const big = blockPngSize(5000, 100);
    expect(big.width).toBe(BLOCK_PNG_MAX_SIDE);
    expect(big.height).toBe(41);
    expect(blockPngSize(1, 1).width).toBe(2);
  });

  it('the block is drawn alone into a canvas of its own and encoded to PNG; the canvas is released', async () => {
    const { a, txt } = setup();
    const made: { width: number; height: number; painted: number }[] = [];
    const calls: string[] = [];
    const ctx = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? () => void calls.push(k) : undefined), set: () => true }) as unknown as CanvasRenderingContext2D;
    const env = {
      now: () => 0,
      createCanvas: (width: number, height: number): SnapshotCanvas => {
        const c = { width, height, painted: 0 };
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
          getContext: () => ((c.painted = calls.length), ctx),
          toBlob: (cb) => cb(new Blob([new Uint8Array([1])], { type: 'image/png' })),
        } as SnapshotCanvas;
      },
    };
    for (const o of [a, txt]) {
      calls.length = 0;
      const p = await blockPng(o, env);
      expect(p.blob.type).toBe('image/png');
      expect(p.width).toBe(Math.round(o.bounds.w * 2));
      expect(calls).toContain('fillRect'); // drawn
    }
    expect(made.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });
});

// ---------- the keys ----------

function key(k: string, m: Partial<Pick<KeyLike, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'target'>> = { metaKey: true }): KeyLike & { prevented: number } {
  const e = { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m, prevented: 0, preventDefault() { e.prevented++; } };
  return e;
}

describe('keys Cmd/Ctrl + C, X, V, D', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('which key is which command: exactly Cmd or Ctrl, no Alt or Shift, any case', () => {
    expect(commandOfKey(key('c'))).toBe('copy');
    expect(commandOfKey(key('X', { ctrlKey: true }))).toBe('cut');
    expect(commandOfKey(key('v'))).toBe('paste');
    expect(commandOfKey(key('d', { ctrlKey: true }))).toBe('duplicate');
    expect(commandOfKey(key('c', {}))).toBeNull();
    expect(commandOfKey(key('c', { metaKey: true, ctrlKey: true }))).toBeNull();
    expect(commandOfKey(key('c', { metaKey: true, shiftKey: true }))).toBeNull();
    expect(commandOfKey(key('c', { metaKey: true, altKey: true }))).toBeNull();
    expect(commandOfKey(key('z'))).toBeNull();
  });

  it('on the page they work, and the browser does not do its own (preventDefault)', () => {
    const r = rig();
    r.tool.select(r.a);
    const c = key('c');
    expect(r.ctl.key(c)).toBe(true);
    expect(c.prevented).toBe(1);
    expect(r.ctl.entry).not.toBeNull();
    const n = r.page.live.length;
    expect(r.ctl.key(key('v', { ctrlKey: true }))).toBe(true);
    expect(r.page.live).toHaveLength(n + 1);
    expect(r.ctl.key(key('d'))).toBe(true);
    expect(r.page.live).toHaveLength(n + 2);
    const before = r.history.sizes.undo;
    expect(r.ctl.key(key('x'))).toBe(true);
    expect(r.history.sizes.undo).toBe(before + 1);
  });

  it('nothing selected, nothing in the clipboard: the keys are left to the browser', () => {
    const r = rig();
    for (const k of ['c', 'x', 'd', 'v']) {
      const e = key(k);
      expect(r.ctl.key(e)).toBe(false);
      expect(e.prevented).toBe(0);
    }
    expect(r.page.live).toHaveLength(2);
  });

  it('in the focus of a text block or a canvas they do nothing for blocks: Cmd+V does not paste a block; in a text block the browser is stopped (10.3), in a canvas it is not', () => {
    const r = rig();
    r.tool.select(r.a);
    r.ctl.copy();
    for (const focus of ['text', 'canvas'] as const) {
      r.state.focus = focus;
      const n = r.page.objects.length;
      const size = r.history.sizes.undo;
      const stopped = focus === 'text' ? 1 : 0; // the keys of a text block never reach the keyboard field's own copy and paste
      for (const k of ['v', 'c', 'x', 'd']) {
        const e = key(k);
        expect(r.ctl.key(e)).toBe(false);
        expect(e.prevented).toBe(stopped);
        const e2 = key(k, { ctrlKey: true });
        expect(r.ctl.key(e2)).toBe(false);
        expect(e2.prevented).toBe(stopped);
      }
      expect(r.page.objects).toHaveLength(n);
      expect(r.history.sizes.undo).toBe(size);
      expect(r.a.deleted).toBe(false);
    }
  });

  it('a field of a dialog and a held key are not touched', () => {
    const r = rig();
    r.tool.select(r.a);
    expect(r.ctl.key(key('c', { metaKey: true, target: { tagName: 'INPUT' } as unknown as EventTarget }))).toBe(false);
    expect(r.ctl.entry).toBeNull();
    expect(r.ctl.key(key('c', { metaKey: true, repeat: true }))).toBe(false);
    expect(r.ctl.key(key('c', { metaKey: true }))).toBe(true);
  });
});
