// Step 10.2: copy, cut, duplicate and paste of the strokes selected with the lasso (Р-10.1, Р-6.7, Р-2.2, М-31):
// the record of canvas items (without loss, relative to the corner of the frame), the paste into the same canvas,
// another canvas, another page and after a restart, the place at the current depth of deep zoom, one history step
// per command, the selection of the pasted strokes, the "Вставить" button, the keys, a kind of item that the
// clipboard code has never heard of, and the PNG of the strokes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardController, pasteAvailable, type ClipboardHost, type KeyLike } from '../src/app/clipboardController';
import { ClipboardStore } from '../src/app/clipboardStore';
import { LassoTool } from '../src/app/lassoTool';
import type { PenHost } from '../src/app/penTools';
import type { SnapshotCanvas } from '../src/app/snapshot';
import { MetaKey } from '../src/app/storage';
import { BLOCK_PNG_MAX_SIDE, ITEMS_PNG_MARGIN, itemsPng, itemsPngSize } from '../src/app/systemClipboard';
import { Toolbars, initialTools } from '../src/app/toolbars';
import { decodeInk } from '../src/ink/codec';
import { lassoSelect, strokesBBox } from '../src/ink/lasso';
import type { Stroke } from '../src/ink/stroke';
import { STROKE_KIND, registerCanvasItemKind, unregisterCanvasItemKind, type CanvasItemKind, type ItemGroup } from '../src/model/canvasItems';
import type { CanvasObject } from '../src/model/canvasObject';
import { CLIPBOARD_VERSION, ITEMS_OFFSET_PX, canvasItemsEntry, decodeEntry, decodeItems, encodeEntry, itemsPosition, placeItems } from '../src/model/clipboard';
import { pasteAnnotationItems, pasteCanvasItems, resizeBlock } from '../src/model/edits';
import { History, type CanvasEdit, type Command } from '../src/model/history';
import { Page } from '../src/model/page';
import { IDENTITY, composeCanvas, toScreen, toWorld, type Camera, type Rect, type Vec } from '../src/view/camera';
import { MIN_FRAME_PX, lassoFrame } from '../src/view/lassoFrame';
import { localArea } from '../src/view/layout';
import { memoryMeta, settle } from './helpers/fakeShow';

// ---------- strokes with every field set ----------

/** A stroke whose coordinates are multiples of its step, so that the bytes keep it exactly. */
function ink(x: number, y: number, o: { step?: number; n?: number; tilt?: boolean; unit?: number; color?: number; width?: number } = {}): Stroke {
  const step = o.step ?? 1 / 16;
  const n = o.n ?? 4;
  const unit = o.unit ?? 1;
  return {
    tool: 0,
    color: o.color ?? 0x2f7df6ff,
    width: o.width ?? 2,
    quantStep: step,
    points: Array.from({ length: n }, (_, i) => ({
      x: x + i * 3.25 * unit,
      y: y + i * 1.5 * unit,
      pressure: (40 + i * 30) / 255, // k/255: the byte keeps it exactly
      ...(o.tilt === false ? {} : { tiltX: 10 + i, tiltY: -20 - i }),
      t: i * 8,
    })),
  };
}

const bbox = (strokes: readonly Stroke[]) => strokesBBox(strokes)!;
const centreOf = (strokes: readonly Stroke[]): Vec => {
  const b = bbox(strokes);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
};
const groupOf = (strokes: readonly Stroke[]): ItemGroup[] => [{ kind: STROKE_KIND, items: strokes.slice() }];

// ---------- the record ----------

describe('record of canvas items (model)', () => {
  const A = ink(10, 10);
  const B = ink(200, 100, { step: 1 / 4096, unit: 1 / 128, tilt: false, color: 0xd62d2dff, width: 0.5 });
  const C = ink(40.5, 60.5, { step: 1 / 2, n: 3, unit: 2 });

  it('keeps every field of every stroke and point: tool, colour, width, quantStep, x, y, pressure, tilt, time', () => {
    const e = canvasItemsEntry(groupOf([A, B, C]), 'p1', 'c1', 5)!;
    expect(e.version).toBe(CLIPBOARD_VERSION);
    expect(e.kind).toBe('canvas-items');
    expect(e.source).toEqual({ pageId: 'p1', ids: ['c1'] });
    const back = decodeEntry(encodeEntry(e))!; // through the bytes kept on the device
    expect(back).toEqual(e);
    const corner = { x: e.from.x, y: e.from.y };
    const placed = placeItems(decodeItems(back as typeof e)!, corner)[0]!.items as Stroke[];
    expect(placed).toEqual([A, B, C]); // the very same strokes, field for field
    expect(placed.map((s) => s.quantStep)).toEqual([1 / 16, 1 / 4096, 1 / 2]);
    expect(placed[0]!.points[1]).toMatchObject({ pressure: 70 / 255, tiltX: 11, tiltY: -21, t: 8 });
    expect(placed[1]!.points[1]!.tiltX).toBeUndefined();
  });

  it('the coordinates are relative to the top-left corner of the frame (the bbox of the strokes, half the width included)', () => {
    const e = canvasItemsEntry(groupOf([A, C]), 'p1', 'c1', 5)!;
    const b = bbox([A, C]);
    expect(e.from).toEqual({ x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY });
    const rel = decodeItems(e)![0]!.items as Stroke[];
    const r = bbox(rel);
    expect(r.minX).toBe(0);
    expect(r.minY).toBe(0);
    expect(r.maxX).toBeCloseTo(e.from.w, 9);
    expect(r.maxY).toBeCloseTo(e.from.h, 9);
  });

  it('the strokes are stored as an .ink file, the codec of the pages', () => {
    const e = canvasItemsEntry(groupOf([A, B]), 'p1', 'c1', 5)!;
    expect(e.groups).toHaveLength(1);
    expect(e.groups[0]).toMatchObject({ kind: 'stroke', count: 2 });
    expect(decodeInk(e.groups[0]!.data)).toHaveLength(2);
    expect(Array.from(e.groups[0]!.data.slice(0, 4))).toEqual([0x57, 0x49, 0x4e, 0x4b]); // "WINK"
  });

  it('nothing to copy: no entry', () => {
    expect(canvasItemsEntry([], 'p', 'c', 0)).toBeNull();
    expect(canvasItemsEntry([{ kind: STROKE_KIND, items: [] }], 'p', 'c', 0)).toBeNull();
    expect(canvasItemsEntry([{ kind: 'nothing-like-this', items: [A] }], 'p', 'c', 0)).toBeNull();
  });

  /** The bytes of the entry with the header changed by `patch`. */
  function altered(patch: (h: Record<string, unknown>) => void, tail?: (blobs: Uint8Array) => Uint8Array): Uint8Array {
    const bytes = encodeEntry(canvasItemsEntry(groupOf([A, B]), 'p1', 'c1', 5)!);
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
    const g = (h: Record<string, unknown>) => (h.groups as Record<string, unknown>[])[0]!;
    expect(decodeEntry(altered((h) => (h.version = CLIPBOARD_VERSION + 1)))).toBeNull();
    expect(decodeEntry(altered((h) => (g(h).kind = 'image')))).toBeNull(); // a kind of item this version does not know
    expect(decodeEntry(altered((h) => (g(h).count = 3)))).toBeNull(); // the count does not match the bytes
    expect(decodeEntry(altered((h) => (g(h).count = 0)))).toBeNull();
    expect(decodeEntry(altered((h) => (g(h).bytes = (g(h).bytes as number) + 1)))).toBeNull();
    expect(decodeEntry(altered((h) => (h.groups = [])))).toBeNull();
    expect(decodeEntry(altered((h) => delete h.groups))).toBeNull();
    expect(decodeEntry(altered((h) => delete h.from))).toBeNull();
    expect(decodeEntry(altered((h) => (h.from = { x: 0, y: 0, w: -1, h: 5 })))).toBeNull();
    expect(decodeEntry(altered((h) => (h.from = { x: null, y: 0, w: 5, h: 5 })))).toBeNull();
    expect(decodeEntry(altered((h) => (h.source = { pageId: 'p', ids: [] })))).toBeNull();
    expect(decodeEntry(altered((h) => (h.source = { pageId: 'p', ids: ['a', 'b'] })))).toBeNull();
    expect(decodeEntry(altered(() => {}, (b) => b.slice(0, b.length - 1)))).toBeNull(); // cut short
    expect(decodeEntry(altered(() => {}, (b) => new Uint8Array([...b, 0])))).toBeNull(); // an extra byte
    expect(decodeEntry(altered(() => {}, (b) => b.map((x, i) => (i < 4 ? 0 : x))))).toBeNull(); // not an .ink file
    expect(decodeEntry(altered((h) => (h.kind = 'flow-items')))).toBeNull(); // the word: 10.3
  });
});

// ---------- the rig: a page with canvases, the real lasso, a history per canvas ----------

const VIEW_W = 1000;
const VIEW_H = 600;

function setup() {
  let t = 1000;
  const clock = () => (t += 1);
  let n = 0;
  const page = new Page({ pageId: 'p1', projectId: 'pr', title: 't' }, clock, () => `id${n++}`);
  const a = page.addCanvas({ x: 100, y: 100, w: 640, h: 420 })!;
  const b = page.addCanvas({ x: 900, y: 100, w: 640, h: 420 })!;
  return { page, a, b, clock, now: () => t };
}

interface RigOptions {
  /** Screen px per local unit of the camera in focus. */
  depth?: number;
  /** Screen position of the local origin of the focused canvas (default: the top-left corner of the work area). */
  at?: Vec;
}

function rig(o: RigOptions = {}) {
  const s = setup();
  const kv = new Map<string, unknown>();
  const histories = new Map<string, History<CanvasEdit>>();
  const hist = (id: string) => histories.get(id) ?? (histories.set(id, new History<CanvasEdit>()), histories.get(id)!);
  const pageHistory = new History();
  const toasts: string[] = [];
  const work: Rect = { x: 0, y: 64, w: VIEW_W, h: VIEW_H };
  const state = {
    page: s.page,
    focus: 'canvas' as 'page' | 'canvas' | 'text',
    canvas: s.a as CanvasObject,
    cam: { x: o.at?.x ?? 0, y: o.at?.y ?? 64, scale: o.depth ?? 1 } as Camera, // local (0, 0) at the top-left corner of the work area
  };
  const record = (cmd: Command | null, scope?: { id: string }) => {
    if (!cmd) return;
    (scope ? hist(scope.id) : pageHistory).push(cmd as CanvasEdit);
  };
  const penHost: PenHost = {
    get page() {
      return state.page;
    },
    pageCam: IDENTITY,
    record: (cmd, scope) => record(cmd, scope),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: (m) => void toasts.push(m),
    ceilingText: 'C',
  };
  const lasso = new LassoTool(penHost, { appendChild() {} } as unknown as HTMLElement, undefined, () => work);
  const writes: { types: Record<string, Promise<Blob>> }[] = [];
  const system = { write: vi.fn(async (items: unknown[]) => void writes.push(...(items as { types: Record<string, Promise<Blob>> }[]))), item: (types: Record<string, Promise<Blob>>) => ({ types }) };
  const itemsPicture = vi.fn(async () => ({ blob: new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }), width: 300, height: 200 }));
  let refreshed = 0;
  const shown: ItemGroup[][] = [];
  const host: ClipboardHost = {
    page: () => state.page,
    focusKind: () => state.focus,
    selected: () => null,
    view: () => ({ x: 0, y: 0, w: 1, h: 1 }),
    deleteSelected: () => {},
    record,
    showPasted: () => {},
    toast: (m) => void toasts.push(m),
    refresh: () => void refreshed++,
    ceilingText: 'C',
    text: () => null,
    settleText: () => {},
    deleteWord: () => {},
    showPastedWords: () => {},
    isTypingField: () => false,
    canvas: () => (state.focus === 'canvas' ? state.canvas : null),
    itemSelection: () => {
      const sel = lasso.selection;
      return sel && sel.obj === state.canvas ? { obj: sel.obj, groups: groupOf(sel.strokes) } : null;
    },
    finishPen: () => {},
    sheetView: () => ({ view: localArea(state.cam, work), scale: state.cam.scale }),
    deleteItems: () => lasso.deleteSelected(),
    showPastedItems: (canvas, groups) => {
      shown.push([...groups]);
      lasso.select(canvas, groups.filter((g) => g.kind === STROKE_KIND).flatMap((g) => g.items as Stroke[]));
    },
  };
  const store = new ClipboardStore(async () => memoryMeta(kv));
  const ctl = new ClipboardController(host, store, { system, itemsPicture, now: s.now });
  /** The lasso selects these strokes of the focused canvas. */
  const select = (...strokes: Stroke[]) => lasso.select(state.canvas, strokes);
  const strokesOf = (c: CanvasObject = state.canvas) => c.strokes;
  return { ...s, kv, histories, hist, pageHistory, toasts, state, work, lasso, ctl, store, writes, system, itemsPicture, select, strokesOf, host, shown, refreshed: () => refreshed };
}

const A = ink(10, 10);
const B = ink(200, 100, { tilt: false });
const C = ink(400.125, 300.5);

describe('canvas items: the commands', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('copy: the history is not touched; both clipboards get the strokes; nothing selected: nothing happens', async () => {
    const r = rig();
    r.a.setStrokes([A, B, C]);
    expect(r.ctl.copy()).toBe(false);
    expect(r.ctl.entry).toBeNull();
    r.select(A, B);
    expect(r.ctl.copy()).toBe(true);
    expect(r.hist(r.a.id).sizes).toEqual({ undo: 0, redo: 0 });
    expect(r.ctl.entry).toMatchObject({ kind: 'canvas-items', source: { pageId: 'p1', ids: [r.a.id] } });
    expect(r.strokesOf()).toEqual([A, B, C]);
    expect(r.writes).toHaveLength(1); // the picture goes to the system clipboard at once
    expect(Object.keys(r.writes[0]!.types)).toEqual(['image/png']);
    await settle();
    expect(r.kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    expect(r.ctl.diagLine()).toContain('элементов canvas 2');
    expect(r.ctl.diagLine()).toContain('PNG 300×200');
    expect((r.itemsPicture.mock.calls as unknown[][])[0]![0]).toEqual(groupOf([A, B])); // the picture is of the selected strokes only
  });

  it('paste into the same canvas is ONE history step of the canvas; undo takes the strokes out, redo brings them back; they are selected', () => {
    const r = rig();
    r.a.setStrokes([A, B, C]);
    r.select(A, B);
    r.ctl.copy();
    r.ctl.paste();
    expect(r.hist(r.a.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.pageHistory.sizes).toEqual({ undo: 0, redo: 0 });
    expect(r.strokesOf()).toHaveLength(5);
    const sel = r.lasso.selection!;
    expect(sel.strokes).toHaveLength(2);
    expect(sel.strokes.every((s) => r.strokesOf().includes(s))).toBe(true);
    expect(sel.strokes.some((s) => [A, B, C].includes(s))).toBe(false); // new strokes, the originals are not the selection
    const after = r.strokesOf();
    r.hist(r.a.id).undo();
    expect(r.strokesOf()).toEqual([A, B, C]);
    r.hist(r.a.id).redo();
    expect(r.strokesOf()).toEqual(after);
  });

  it('cut is ONE history step (copy + delete); one undo brings all the strokes back; the clipboard keeps them', () => {
    const r = rig();
    r.a.setStrokes([A, B, C]);
    r.select(A, B);
    r.ctl.cut();
    expect(r.hist(r.a.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.strokesOf()).toEqual([C]);
    expect(r.ctl.entry?.kind).toBe('canvas-items');
    expect(r.lasso.selection).toBeNull();
    r.hist(r.a.id).undo();
    expect(r.strokesOf()).toEqual([A, B, C]);
    r.hist(r.a.id).redo();
    expect(r.strokesOf()).toEqual([C]);
  });

  it('duplicate is ONE history step: a copy next to the original, the clipboard is updated too, the copy is selected', () => {
    const r = rig();
    r.a.setStrokes([A, B, C]);
    r.select(A);
    r.ctl.duplicate();
    expect(r.hist(r.a.id).sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.strokesOf()).toHaveLength(4);
    const d = r.lasso.selection!.strokes[0]!;
    const step = ITEMS_OFFSET_PX / 1;
    expect(d.points[0]!.x).toBeCloseTo(A.points[0]!.x + step, 9);
    expect(d.points[0]!.y).toBeCloseTo(A.points[0]!.y + step, 9);
    expect(r.ctl.entry?.source.ids).toEqual([r.a.id]);
    expect(r.writes).toHaveLength(1);
    r.hist(r.a.id).undo();
    expect(r.strokesOf()).toEqual([A, B, C]);
  });

  it('a cut and a paste are two steps; undo twice leaves the canvas as it was', () => {
    const r = rig();
    r.a.setStrokes([A, B]);
    r.select(A, B);
    r.ctl.cut();
    r.ctl.paste();
    expect(r.hist(r.a.id).sizes.undo).toBe(2);
    expect(r.strokesOf()).toHaveLength(2);
    r.hist(r.a.id).undo();
    r.hist(r.a.id).undo();
    expect(r.strokesOf()).toEqual([A, B]);
  });

  it('the pasted strokes are exactly the copied ones: every field of every point, the size in local units', () => {
    const r = rig();
    const deep = ink(1.5, 2.25, { step: 1 / 4096, unit: 1 / 128, width: 0.0625 });
    r.a.setStrokes([A, deep]);
    r.select(A, deep);
    r.ctl.copy();
    r.state.canvas = r.b; // another canvas of the page
    r.ctl.paste();
    const pasted = r.strokesOf(r.b);
    expect(pasted).toHaveLength(2);
    const dx = pasted[0]!.points[0]!.x - A.points[0]!.x;
    const dy = pasted[0]!.points[0]!.y - A.points[0]!.y;
    [A, deep].forEach((orig, i) => {
      const p = pasted[i]!;
      expect(p).toMatchObject({ tool: orig.tool, color: orig.color, width: orig.width, quantStep: orig.quantStep });
      p.points.forEach((q, j) => {
        const o = orig.points[j]!;
        expect(q.x - o.x).toBeCloseTo(dx, 9);
        expect(q.y - o.y).toBeCloseTo(dy, 9);
        expect({ pressure: q.pressure, tiltX: q.tiltX, tiltY: q.tiltY, t: q.t }).toEqual({ pressure: o.pressure, tiltX: o.tiltX, tiltY: o.tiltY, t: o.t });
      });
    });
    const before = bbox([A, deep]);
    const after = bbox(pasted);
    expect(after.maxX - after.minX).toBeCloseTo(before.maxX - before.minX, 9); // the size in local units is the original's
    expect(after.maxY - after.minY).toBeCloseTo(before.maxY - before.minY, 9);
  });

  it('into another canvas, another page and after a restart', async () => {
    const r = rig();
    r.a.setStrokes([A, B]);
    r.select(A, B);
    r.ctl.copy();
    await settle();
    // another page of the same device
    const other = new Page({ pageId: 'p2', projectId: 'pr', title: 'u' }, undefined, (() => { let n = 0; return () => `o${n++}`; })());
    const oc = other.addCanvas({ x: 0, y: 0, w: 500, h: 300 })!;
    r.state.page = other;
    r.state.canvas = oc;
    r.ctl.paste();
    expect(oc.strokes).toHaveLength(2);
    expect(other.live).toHaveLength(1); // no block appeared on the page
    expect(r.hist(oc.id).sizes.undo).toBe(1);
    // "restart": a new controller on the same device reads the record and pastes
    const again = new ClipboardController({ ...r.host, canvas: () => oc2, page: () => other }, new ClipboardStore(async () => memoryMeta(r.kv)), { system: null, now: r.now });
    const oc2 = other.addCanvas({ x: 600, y: 0, w: 500, h: 300 })!;
    expect(again.canPaste).toBe(false);
    await again.load();
    expect(again.canPaste).toBe(true);
    again.paste();
    expect(oc2.strokes).toHaveLength(2);
    expect(oc2.strokes[0]).toMatchObject({ quantStep: A.quantStep, color: A.color });
    expect(oc2.strokes[0]!.points.map((p) => p.pressure)).toEqual(A.points.map((p) => p.pressure));
  });

  it('a read-only (undecodable) canvas refuses with a toast, nothing changes', () => {
    const r = rig();
    r.a.setStrokes([A]);
    r.select(A);
    r.ctl.copy();
    const broken = new Page({ pageId: 'p3', projectId: 'pr', title: 'x' }).addCanvas({ x: 0, y: 0, w: 10, h: 10 })!;
    Object.defineProperty(broken, 'broken', { value: 'bad' });
    r.state.canvas = broken;
    r.ctl.paste();
    expect(r.toasts).toEqual(['Блок не прочитался и открыт только для просмотра']);
    expect(broken.strokes).toHaveLength(0);
    expect(r.hist(broken.id).sizes.undo).toBe(0);
  });
});

// ---------- the place: the centre of the visible inner area at the current depth ----------

describe('the place of pasted strokes', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  const SRC = [ink(10, 10), ink(60, 40)];

  /** The strokes are copied at x1 and pasted into the other canvas with the camera in `focusCam`. */
  function pasteElsewhere(focusCam: Camera) {
    const r = rig();
    r.a.setStrokes(SRC);
    r.select(...SRC);
    r.ctl.copy();
    r.state.canvas = r.b;
    r.state.cam = focusCam;
    r.ctl.paste();
    return r;
  }

  it('x1: the middle of the work area; the strokes are not where the originals were', () => {
    const r = pasteElsewhere({ x: 0, y: 0, scale: 1 });
    const centre = toWorld(r.state.cam, { x: r.work.x + r.work.w / 2, y: r.work.y + r.work.h / 2 });
    const c = centreOf(r.strokesOf(r.b));
    expect(c.x).toBeCloseTo(centre.x, 6);
    expect(c.y).toBeCloseTo(centre.y, 6);
    expect(centre).toEqual({ x: 500, y: 64 + 300 }); // the camera of this case has the local plane at the screen
    expect(bbox(r.strokesOf(r.b)).minX).not.toBeCloseTo(bbox(SRC).minX, 0);
  });

  it('x12: the middle of the work area at THIS depth: a few local units, inside what is on the screen', () => {
    // the camera of a canvas at inner ×12: local (100, 50) is at the screen point (300, 200)
    const cam = composeCanvas({ x: 0, y: 0, scale: 1 }, { x: 0, y: 0 }, { x: 300 - 100 * 12, y: 200 - 50 * 12, scale: 12 });
    expect(cam.scale).toBe(12);
    const r = pasteElsewhere(cam);
    const pasted = r.strokesOf(r.b);
    const centre = toWorld(cam, { x: r.work.x + r.work.w / 2, y: r.work.y + r.work.h / 2 });
    const c = centreOf(pasted);
    expect(c.x).toBeCloseTo(centre.x, 6);
    expect(c.y).toBeCloseTo(centre.y, 6);
    // every point is on the screen: the strokes did not go off to the place they would have at x1
    const scr = pasted.flatMap((s) => s.points.map((p) => ({ x: p.x * cam.scale + cam.x, y: p.y * cam.scale + cam.y })));
    expect(scr.every((p) => p.x >= 0 && p.x <= VIEW_W && p.y >= r.work.y && p.y <= r.work.y + r.work.h)).toBe(true);
    // and they keep their size in local units, so they are 12 times bigger on the screen than at x1
    const b = bbox(pasted);
    const o = bbox(SRC);
    expect(b.maxX - b.minX).toBeCloseTo(o.maxX - o.minX, 9);
  });

  it('the work area in the local coordinates of the camera', () => {
    const cam: Camera = { x: -2400, y: -400, scale: 12 };
    expect(localArea(cam, { x: 0, y: 64, w: 1000, h: 600 })).toEqual({ x: 200, y: (64 + 400) / 12, w: 1000 / 12, h: 50 });
  });

  it('"Вставить" with the original in sight goes to the CENTRE (not next to the original), at any depth', () => {
    for (const depth of [1, 12]) {
      // the original is in sight, up and left of the middle of the screen
      const r = rig({ depth, at: { x: 300 - 40 * depth, y: 200 - 30 * depth } });
      r.a.setStrokes(SRC);
      r.select(...SRC);
      r.ctl.copy();
      r.ctl.paste();
      const c = centreOf(r.lasso.selection!.strokes);
      const centre = toWorld(r.state.cam, { x: 500, y: 364 });
      expect(c.x).toBeCloseTo(centre.x, 6);
      expect(c.y).toBeCloseTo(centre.y, 6);
      expect(r.strokesOf()).toHaveLength(4);
      // the original is not at the centre, so this is not a coincidence
      const o = centreOf(SRC);
      expect(Math.hypot(c.x - o.x, c.y - o.y) * depth).toBeGreaterThan(30); // screen px
    }
  });

  it('"Дублировать" with the original in sight: ITEMS_OFFSET_PX of the SCREEN right and down, i.e. 24/scale local units at any depth', () => {
    expect(ITEMS_OFFSET_PX).toBe(24);
    for (const depth of [1, 12]) {
      const r = rig({ depth, at: { x: 500 - 40 * depth, y: 364 - 30 * depth } });
      r.a.setStrokes(SRC);
      r.select(...SRC);
      r.ctl.duplicate();
      const copy = r.lasso.selection!.strokes;
      expect(copy[0]!.points[0]!.x - SRC[0]!.points[0]!.x).toBeCloseTo(24 / depth, 9);
      expect(copy[0]!.points[0]!.y - SRC[0]!.points[0]!.y).toBeCloseTo(24 / depth, 9);
      expect(r.strokesOf()).toHaveLength(4);
      expect(r.hist(r.a.id).sizes.undo).toBe(1);
    }
  });

  it('"Дублировать" with the original out of sight goes to the centre, like "Вставить"', () => {
    for (const depth of [1, 12]) {
      const r = rig({ depth, at: { x: -5000, y: -5000 } }); // the selection is far off the screen
      r.a.setStrokes(SRC);
      r.select(...SRC);
      r.ctl.duplicate();
      const c = centreOf(r.lasso.selection!.strokes);
      const centre = toWorld(r.state.cam, { x: 500, y: 364 });
      expect(c.x).toBeCloseTo(centre.x, 6);
      expect(c.y).toBeCloseTo(centre.y, 6);
      expect(r.hist(r.a.id).sizes.undo).toBe(1);
    }
  });

  it('a cut and a paste: the centre (the cut-away original is no anchor)', () => {
    const q = rig();
    q.a.setStrokes(SRC);
    q.select(...SRC);
    q.ctl.cut();
    q.ctl.paste();
    const centreQ = toWorld(q.state.cam, { x: 500, y: 364 });
    const cq = centreOf(q.lasso.selection!.strokes);
    expect(cq.x).toBeCloseTo(centreQ.x, 6);
    expect(cq.y).toBeCloseTo(centreQ.y, 6);
  });

  it('a repeated paste goes along the diagonal by one step each time, and never lies exactly on a copy', () => {
    const r = rig();
    r.a.setStrokes(SRC);
    r.select(...SRC);
    r.ctl.copy();
    r.ctl.paste();
    const first = r.lasso.selection!.strokes[0]!.points[0]!;
    r.ctl.paste();
    const second = r.lasso.selection!.strokes[0]!.points[0]!;
    r.ctl.paste();
    const third = r.lasso.selection!.strokes[0]!.points[0]!;
    expect(second.x - first.x).toBeCloseTo(24, 9);
    expect(second.y - first.y).toBeCloseTo(24, 9);
    expect(third.x - second.x).toBeCloseTo(24, 9);
    expect(r.strokesOf()).toHaveLength(2 + 6);
    // at x12 the step is 2 local units
    const d = rig({ depth: 12, at: { x: 500 - 40 * 12, y: 364 - 30 * 12 } });
    d.a.setStrokes(SRC);
    d.select(...SRC);
    d.ctl.copy();
    d.ctl.paste();
    const p1 = d.lasso.selection!.strokes[0]!.points[0]!;
    d.ctl.paste();
    const p2 = d.lasso.selection!.strokes[0]!.points[0]!;
    expect(p2.x - p1.x).toBeCloseTo(2, 9);
  });

  it('the place function: centre, anchor, cascade (no ceiling inside a canvas)', () => {
    const view: Rect = { x: 100, y: 200, w: 40, h: 20 };
    expect(itemsPosition({ w: 10, h: 4 }, view, null, 2, () => false)).toEqual({ x: 115, y: 208 });
    expect(itemsPosition({ w: 10, h: 4 }, view, { x: 5, y: 6 }, 2, () => false)).toEqual({ x: 7, y: 8 });
    const taken = new Set(['115,208', '117,210']);
    expect(itemsPosition({ w: 10, h: 4 }, view, null, 2, (p) => taken.has(`${p.x},${p.y}`))).toEqual({ x: 119, y: 212 });
    expect(itemsPosition({ w: 10, h: 4 }, view, null, 2, () => true)).toEqual({ x: 115 + 49 * 2, y: 208 + 49 * 2 }); // never refuses
  });

  it('pasted items are as small or as large as the depth makes them: always pasted and selected', () => {
    // the strokes copied at x1 (20 local units wide) pasted at x1000: about 20000 px wide, and at x0.25: 5 px
    for (const depth of [1000, 0.25]) {
      const r = rig();
      r.a.setStrokes(SRC);
      r.select(...SRC);
      r.ctl.copy();
      r.state.canvas = r.b;
      r.state.cam = { x: 0, y: 0, scale: depth };
      r.ctl.paste();
      expect(r.strokesOf(r.b)).toHaveLength(2);
      expect(r.lasso.selection?.strokes).toHaveLength(2);
      expect(r.hist(r.b.id).sizes.undo).toBe(1);
    }
  });
});

// ---------- the selection of the pasted strokes: they can be dragged ----------

describe('the pasted strokes are selected and can be moved', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('a pen-down inside the frame of the pasted strokes drags them: one more step of the canvas history', () => {
    const r = rig();
    r.a.setStrokes([A, B]);
    r.select(A);
    r.ctl.copy();
    r.state.canvas = r.b;
    r.ctl.paste();
    const pasted = r.lasso.selection!.strokes;
    const c = toScreen(r.state.cam, centreOf(pasted)); // x1: the screen is the local plane moved down by the bar
    const from = pasted[0]!.points[0]!;
    const g = r.lasso.down({ x: c.x, y: c.y, pressure: 0.5, t: 0, pointerType: 'pen' }, r.b, r.state.cam);
    g.move([{ x: c.x + 40, y: c.y + 30, pressure: 0.5, t: 10, pointerType: 'pen' }], []);
    g.up();
    expect(r.hist(r.b.id).sizes.undo).toBe(2); // the paste and the move
    const moved = r.strokesOf(r.b)[0]!;
    expect(moved.points[0]!.x - from.x).toBeCloseTo(40, 9);
    expect(moved.points[0]!.y - from.y).toBeCloseTo(30, 9);
    expect(moved.quantStep).toBe(A.quantStep);
    r.hist(r.b.id).undo();
    expect(r.strokesOf(r.b)[0]!.points[0]!.x).toBeCloseTo(from.x, 9);
  });

  it('the lasso still selects what it draws around (the selection of 10.2 did not change it)', () => {
    const poly = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }];
    expect(lassoSelect([A, B, C], poly)).toEqual([A, B]);
  });
});

// ---------- the frame of a very small or a very large selection ----------

describe('the frame of the selection stays visible', () => {
  const work: Rect = { x: 0, y: 64, w: 1000, h: 600 };

  it('an ordinary selection keeps its true rectangle', () => {
    const r = { x: 100, y: 200, w: 300, h: 150 };
    expect(lassoFrame(r, work)).toEqual(r);
  });

  it('a tiny selection (a few px at deep zoom) gets a frame of MIN_FRAME_PX around its centre', () => {
    expect(MIN_FRAME_PX).toBe(28);
    expect(lassoFrame({ x: 500, y: 300, w: 2, h: 0.5 }, work)).toEqual({ x: 487, y: 300 + 0.25 - 14, w: 28, h: 28 });
  });

  it('a selection larger than the work area is cut to it, with a small inset, so that its frame is seen', () => {
    const f = lassoFrame({ x: -4000, y: -3000, w: 9000, h: 8000 }, work);
    expect(f).toEqual({ x: 3, y: 67, w: 994, h: 594 });
    // only the long side: the other keeps its place
    expect(lassoFrame({ x: -500, y: 200, w: 3000, h: 100 }, work)).toEqual({ x: 3, y: 200, w: 994, h: 100 });
  });

  it('a selection that is wholly off the screen keeps its place (it is only panned away)', () => {
    expect(lassoFrame({ x: 5000, y: 5000, w: 100, h: 100 }, work)).toEqual({ x: 5000, y: 5000, w: 100, h: 100 });
  });
});

// ---------- the "Вставить" button ----------

describe('the "Вставить" button', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('items: with canvas items in the clipboard, in canvas focus and on the page (into the annotations), never in text focus', () => {
    const r = rig();
    r.a.setStrokes([A]);
    expect(r.ctl.canPaste).toBe(false);
    r.select(A);
    r.ctl.copy();
    expect(r.ctl.canPaste).toBe(true); // canvas focus
    r.state.focus = 'page';
    expect(r.ctl.canPaste).toBe(true); // on the page too, into the annotations (step 10.4)
    r.state.focus = 'text';
    expect(r.ctl.canPaste).toBe(false);
    const e = r.ctl.entry;
    expect(pasteAvailable(e, 'canvas')).toBe(true);
    expect(pasteAvailable(e, 'page')).toBe(true);
    expect(pasteAvailable(e, 'text')).toBe(false);
    expect(pasteAvailable(null, 'canvas')).toBe(false);
    // a refused click on a hidden button pastes nothing, neither into a canvas nor onto the page
    r.state.focus = 'text';
    r.ctl.paste();
    expect(r.strokesOf()).toEqual([A]);
    expect(r.page.annotations.strokes).toEqual([]);
    expect(r.shown).toEqual([]);
    expect([r.pageHistory.sizes.undo, r.hist(r.a.id).sizes.undo]).toEqual([0, 0]);
    // on the page the same button puts the strokes into the annotations, not into the canvas they came from
    r.state.focus = 'page';
    r.ctl.paste();
    expect(r.page.annotations.strokes).toHaveLength(1);
    expect(r.strokesOf()).toEqual([A]);
    expect([r.pageHistory.sizes.undo, r.hist(r.a.id).sizes.undo]).toEqual([1, 0]);
  });

  it('a block in the clipboard does not paste into a canvas; copying strokes replaces the block in the single clipboard', () => {
    const r = rig();
    r.a.setStrokes([A]);
    const rt = { ...r.host, selected: () => r.a, focusKind: () => r.state.focus };
    const ctl = new ClipboardController(rt, r.store, { system: null, now: r.now });
    r.state.focus = 'page';
    expect(ctl.copy()).toBe(true);
    expect(ctl.entry?.kind).toBe('blocks');
    r.state.focus = 'canvas';
    expect(ctl.canPaste).toBe(false);
    ctl.paste();
    expect(r.strokesOf()).toEqual([A]);
    r.select(A);
    ctl.copy();
    expect(ctl.entry?.kind).toBe('canvas-items');
    expect(ctl.canPaste).toBe(true);
    r.state.focus = 'page';
    expect(ctl.canPaste).toBe(true);
    const blocks = r.page.live.length;
    ctl.paste(); // the strokes, not the block that was in the clipboard before them
    expect(r.page.live).toHaveLength(blocks);
    expect(r.page.annotations.strokes).toHaveLength(1);
    r.state.focus = 'text';
    expect(ctl.canPaste).toBe(false);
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
      addEventListener() {},
      appendChild(c: unknown) {
        node.children.push(c);
        return c;
      },
      getBoundingClientRect: () => ({ height: 0, top: 0 }),
    };
    return node;
  }

  it('the panels: the pen panel has its own "Вставить", shown in canvas focus only, the page panel\'s in page mode only', () => {
    vi.stubGlobal('document', { createElement: () => fakeNode() });
    const [pen, page, text] = [fakeNode(), fakeNode(), fakeNode()];
    const bars = new Toolbars(initialTools(), pen as never, page as never, text as never, () => {}, { undo() {}, redo() {}, deleteWord() {}, copy() {}, cut() {}, duplicate() {}, keyboard() {}, selectAll() {}, paste() {} });
    const pasteOf = (bar: ReturnType<typeof fakeNode>) => (bar.children as ReturnType<typeof fakeNode>[]).find((c) => c.textContent === 'Вставить')!;
    expect(pasteOf(pen)).toBeDefined();
    expect(pasteOf(page)).toBeDefined();
    const hidden = (bar: ReturnType<typeof fakeNode>) => pasteOf(bar).classList.contains('hidden');
    bars.update('canvas', true, false, false, false, false, true);
    expect([hidden(pen), hidden(page)]).toEqual([false, true]);
    bars.update('page', true, false, false, false, false, true);
    expect([hidden(pen), hidden(page)]).toEqual([true, false]);
    bars.update('canvas', true, false, false, false, false, false);
    expect([hidden(pen), hidden(page)]).toEqual([true, true]);
  });
});

// ---------- the keys ----------

function key(k: string, m: Partial<Pick<KeyLike, 'metaKey' | 'ctrlKey' | 'target'>> = { metaKey: true }): KeyLike & { prevented: number } {
  const e = { key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m, prevented: 0, preventDefault() { e.prevented++; } };
  return e;
}

describe('keys Cmd/Ctrl + C, X, V, D in canvas focus', () => {
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('they work on the selected strokes, and the browser does not do its own', () => {
    const r = rig();
    r.a.setStrokes([A, B]);
    r.select(A);
    const c = key('c');
    expect(r.ctl.key(c)).toBe(true);
    expect(c.prevented).toBe(1);
    expect(r.ctl.entry?.kind).toBe('canvas-items');
    expect(r.ctl.key(key('v', { ctrlKey: true }))).toBe(true);
    expect(r.strokesOf()).toHaveLength(3);
    expect(r.ctl.key(key('d'))).toBe(true);
    expect(r.strokesOf()).toHaveLength(4);
    const before = r.hist(r.a.id).sizes.undo;
    expect(r.ctl.key(key('x'))).toBe(true);
    expect(r.hist(r.a.id).sizes.undo).toBe(before + 1);
    expect(r.strokesOf()).toHaveLength(3);
  });

  it('nothing selected (nothing to copy, cut, duplicate) or nothing to paste: the keys are left to the browser', () => {
    const r = rig();
    r.a.setStrokes([A]);
    for (const k of ['c', 'x', 'd', 'v']) {
      const e = key(k);
      expect(r.ctl.key(e)).toBe(false);
      expect(e.prevented).toBe(0);
    }
    expect(r.strokesOf()).toEqual([A]);
  });

  it('in text focus, in a field of a dialog and with a held key they do nothing for strokes', () => {
    const r = rig();
    r.a.setStrokes([A]);
    r.select(A);
    r.ctl.copy();
    r.state.focus = 'text';
    for (const k of ['v', 'c', 'x', 'd']) {
      const e = key(k);
      expect(r.ctl.key(e)).toBe(false); // nothing is done for strokes (the keys of a text block are the words', 10.3: stopped for the browser, nothing else)
      expect(e.prevented).toBe(1);
    }
    r.state.focus = 'canvas';
    expect(r.ctl.key(key('v', { metaKey: true, target: { tagName: 'INPUT' } as unknown as EventTarget }))).toBe(false);
    expect(r.ctl.key(key('v', { metaKey: true, target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget }))).toBe(false);
    expect(r.strokesOf()).toEqual([A]);
    expect(r.hist(r.a.id).sizes.undo).toBe(0);
  });
});

// ---------- a kind of item the clipboard has never heard of ----------

interface Fake {
  at: { x: number; y: number };
  label: string;
}

describe('the clipboard goes through the kinds of canvas item', () => {
  const store: Fake[] = [];
  const edits: string[] = [];
  const fakeKind: CanvasItemKind<Fake> = {
    kind: 'fake-image',
    bounds: (f) => ({ minX: f.at.x, minY: f.at.y, maxX: f.at.x + 10, maxY: f.at.y + 6 }),
    translate: (f, dx, dy) => ({ ...f, at: { x: f.at.x + dx, y: f.at.y + dy } }),
    scale: (f, k) => ({ ...f, at: { x: f.at.x * k, y: f.at.y * k } }),
    encode: (items) => new TextEncoder().encode(JSON.stringify(items)),
    decode: (b) => JSON.parse(new TextDecoder().decode(b)) as Fake[],
    has: (_c, f) => store.some((g) => g.label === f.label && Math.abs(g.at.x - f.at.x) < 1e-9 && Math.abs(g.at.y - f.at.y) < 1e-9),
    add(canvas, items) {
      store.push(...items);
      const n = items.length;
      edits.push('add');
      return {
        target: canvas.id,
        undo: () => void store.splice(store.length - n, n),
        redo: () => void store.push(...items),
        remap() {},
      };
    },
    draw: () => {},
  };
  beforeEach(() => {
    store.length = 0;
    edits.length = 0;
    registerCanvasItemKind(fakeKind);
    vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) });
  });
  afterEach(() => {
    unregisterCanvasItemKind('fake-image');
    vi.unstubAllGlobals();
  });

  it('a new kind is copied, stored, read back and pasted with no change in the clipboard code: it only registers itself', async () => {
    const r = rig({ depth: 1, at: { x: 0, y: 0 } });
    // the lasso of the app selects strokes; the clipboard takes whatever groups the host gives it
    const items: Fake[] = [{ at: { x: 100, y: 50 }, label: 'logo' }, { at: { x: 130, y: 70 }, label: 'photo' }];
    const own: ClipboardHost = { ...r.host, itemSelection: () => ({ obj: r.a, groups: [{ kind: 'fake-image', items }] }) };
    const ctl = new ClipboardController(own, r.store, { system: null, now: r.now });
    expect(ctl.copy()).toBe(true);
    const e = ctl.entry!;
    expect(e.kind).toBe('canvas-items');
    expect(e.kind === 'canvas-items' && e.from).toEqual({ x: 100, y: 50, w: 40, h: 26 });
    expect(e.kind === 'canvas-items' && e.groups[0]).toMatchObject({ kind: 'fake-image', count: 2 });
    await settle();
    // through the bytes of the device and a restart
    const again = new ClipboardController(own, new ClipboardStore(async () => memoryMeta(r.kv)), { system: null, now: r.now });
    await again.load();
    expect(again.canPaste).toBe(true);
    again.paste();
    expect(edits).toEqual(['add']);
    expect(store).toHaveLength(2);
    expect(store[1]!.label).toBe('photo');
    // the relative positions are kept: 30 right and 20 down from the first
    expect(store[1]!.at.x - store[0]!.at.x).toBeCloseTo(30, 9);
    expect(store[1]!.at.y - store[0]!.at.y).toBeCloseTo(20, 9);
    expect(r.hist(r.a.id).sizes.undo).toBe(1);
    expect(r.shown.map((g) => g.map((x) => x.kind))).toEqual([['fake-image']]); // the host is told what was pasted; what it selects is its business
  });

  it('a record of a kind that is not registered (any more) reads as an empty clipboard', async () => {
    const e = canvasItemsEntry([{ kind: 'fake-image', items: [{ at: { x: 1, y: 2 }, label: 'x' }] }], 'p', 'c', 1)!;
    const bytes = encodeEntry(e);
    expect(decodeEntry(bytes)).not.toBeNull();
    unregisterCanvasItemKind('fake-image');
    expect(decodeEntry(bytes)).toBeNull();
  });

  it('a paste into a canvas that does not show it all shrinks a kind through its own `scale`', () => {
    const r = rig({ depth: 100, at: { x: 0, y: 0 } }); // 10 × 6 local units are visible
    const items: Fake[] = [{ at: { x: 100, y: 50 }, label: 'logo' }, { at: { x: 130, y: 70 }, label: 'photo' }]; // the frame is 40 × 26
    const own: ClipboardHost = { ...r.host, itemSelection: () => ({ obj: r.a, groups: [{ kind: 'fake-image', items }] }) };
    const ctl = new ClipboardController(own, r.store, { system: null, now: r.now });
    ctl.copy();
    ctl.paste();
    const k = Math.min(10 / 40, 6 / 26);
    expect(store).toHaveLength(2);
    expect(store[1]!.at.x - store[0]!.at.x).toBeCloseTo(30 * k, 9);
    expect(store[1]!.at.y - store[0]!.at.y).toBeCloseTo(20 * k, 9);
  });

  it('a kind that cannot lie on the page is not pasted into the annotations: nothing changes', () => {
    const r = rig();
    const items: Fake[] = [{ at: { x: 100, y: 50 }, label: 'logo' }];
    const own: ClipboardHost = { ...r.host, itemSelection: () => ({ obj: r.a, groups: [{ kind: 'fake-image', items }] }) };
    const ctl = new ClipboardController(own, r.store, { system: null, now: r.now });
    ctl.copy();
    r.state.focus = 'page';
    expect(pasteAnnotationItems(r.page, ctl.entry!, { x: 0, y: 0 })).toBeNull();
    ctl.paste();
    expect(edits).toEqual([]);
    expect(store).toEqual([]);
    expect(r.page.annotations.strokes).toEqual([]);
    expect(r.pageHistory.sizes.undo).toBe(0);
  });

  it('strokes and another kind in one selection are ONE step of the history, undone together', () => {
    const r = rig();
    r.a.setStrokes([A]);
    const items: Fake[] = [{ at: { x: 100, y: 50 }, label: 'logo' }];
    const e = canvasItemsEntry([{ kind: STROKE_KIND, items: [A] }, { kind: 'fake-image', items }], 'p1', r.a.id, 1)!;
    const res = pasteCanvasItems(r.a, e, { x: 300, y: 300 })!;
    expect(res.groups.map((g) => g.kind)).toEqual([STROKE_KIND, 'fake-image']);
    expect(r.strokesOf()).toHaveLength(2);
    expect(store).toHaveLength(1);
    res.cmd.undo();
    expect(r.strokesOf()).toEqual([A]);
    expect(store).toHaveLength(0);
    res.cmd.redo();
    expect(r.strokesOf()).toHaveLength(2);
    expect(store).toHaveLength(1);
  });
});

// ---------- the history of a canvas follows a resize ----------

describe('undo of a paste after the block was resized from its left edge', () => {
  it('the pasted strokes go back with the others (the paste is an edit that the canvas history can remap)', () => {
    const { a, now } = setup();
    a.setStrokes([A]);
    const e = canvasItemsEntry(groupOf([A]), 'p1', a.id, now())!;
    const h = new History<CanvasEdit>();
    const res = pasteCanvasItems(a, e, { x: 100, y: 100 })!;
    h.push(res.cmd);
    resizeBlock(a, { x: a.bounds.x - 50, y: a.bounds.y, w: a.bounds.w + 50, h: a.bounds.h }, () => h); // content shifts right by 50
    expect(a.strokes[1]!.points[0]!.x).toBeCloseTo(101 + 50, 9); // pasted at 101 (the corner of the frame is 1 left of the stroke), shifted with the content
    h.undo();
    expect(a.strokes).toHaveLength(1);
    expect(a.strokes[0]!.points[0]!.x).toBeCloseTo(A.points[0]!.x + 50, 9);
  });
});

// ---------- the PNG of the strokes ----------

describe('the PNG of the strokes in the system clipboard', () => {
  it('the size: twice what the strokes have on the screen, a white margin, the longer side at most BLOCK_PNG_MAX_SIDE', () => {
    expect(ITEMS_PNG_MARGIN).toBe(8);
    expect(itemsPngSize(100, 50, 1)).toEqual({ width: 216, height: 116, scale: 2 });
    expect(itemsPngSize(100, 50, 12)).toMatchObject({ scale: ((BLOCK_PNG_MAX_SIDE - 16) / 100) });
    expect(itemsPngSize(100, 50, 12).width).toBe(BLOCK_PNG_MAX_SIDE);
    const deep = itemsPngSize(0.5, 0.25, 4000); // half a unit at x4000: 2000 px on the screen
    expect(deep.width).toBeLessThanOrEqual(BLOCK_PNG_MAX_SIDE);
    expect(Math.max(deep.width, deep.height)).toBe(BLOCK_PNG_MAX_SIDE);
    expect(itemsPngSize(0.001, 0.001, 0.25).width).toBe(16); // the margin only, never zero
  });

  it('the strokes are drawn alone, on white, into a canvas of its own that is released; no block, no canvas frame', async () => {
    const strokes = [ink(10, 10), ink(60, 40)];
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
    const p = await itemsPng(groupOf(strokes), 1, env);
    expect(p.blob.type).toBe('image/png');
    const b = bbox(strokes);
    expect(p.width).toBe(Math.round((b.maxX - b.minX) * 2) + 16);
    expect(p.height).toBe(Math.round((b.maxY - b.minY) * 2) + 16);
    expect(made[0]!.alpha).toBe(false); // opaque
    expect(calls.find((c) => c.name === 'set:fillStyle')!.args[0]).toBe('#ffffff');
    expect(calls.find((c) => c.name === 'fillRect')!.args).toEqual([0, 0, p.width, p.height]); // white first
    expect(calls.filter((c) => c.name === 'fill')).toHaveLength(2); // one fill per stroke
    expect(made.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it('no strokes, no picture: a rejection the controller turns into a line of the diagnostics', async () => {
    await expect(itemsPng([], 1)).rejects.toThrow();
  });
});

describe('the record of items on the device', () => {
  it('survives a restart and a change of page; an unknown value reads as empty', async () => {
    const kv = new Map<string, unknown>();
    const e = canvasItemsEntry(groupOf([A, B]), 'p1', 'c1', 5)!;
    await new ClipboardStore(async () => memoryMeta(kv)).save(e);
    expect(kv.get(MetaKey.clipboard)).toBeInstanceOf(ArrayBuffer);
    const back = (await new ClipboardStore(async () => memoryMeta(kv)).load())!;
    expect(back).toEqual(e);
    kv.set(MetaKey.clipboard, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]).buffer);
    expect(await new ClipboardStore(async () => memoryMeta(kv)).load()).toBeNull();
  });
});
