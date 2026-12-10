// The application clipboard (Р-10.1, М-31): one last record that holds what was copied
// without loss, survives a restart and a change of page, and is built on the general
// object interface (Р-6.5): for a block the data is exactly what the block gives for
// .wbpage (its manifest record, .ink and flow — PageObject.serialize()), and a pasted
// block is built from them by the same reviver as a block of an opened page
// (objectKinds.ts). Nothing here knows which kinds of object exist, so a new kind (an
// image, after the MVP) is copied and pasted by implementing PageObject and registering
// its reviver, with no change to this file.
//
// Kinds of content: `blocks` (10.1), `canvas-items` (10.2: the items of a lasso selection of
// a canvas, strokes now and an image underlay later; each item kind is registered in canvasItems.ts and
// is stored as the bytes of its own kind, strokes as an .ink file) and `flow-items` (10.3: the words of a
// text block, a handwritten one or a typed one, stored the way a text block keeps its flow in .wbpage:
// the .ink of its strokes and the flow file) are implemented: a stored record of a kind that is not
// known reads as an empty clipboard.
//
// Pure functions, no DOM; the IndexedDB side is app/clipboardStore.ts.

import type { Rect, Vec } from '../view/camera';
import { decodeInk, encodeInk } from '../ink/codec';
import { canvasItemKind, groupsRect, shiftGroups, type ItemGroup } from './canvasItems';
import { encodeFlow, flowStrokes, parseFlow } from './flowFormat';
import { unionRects } from './growth';
import { parseObjectRecord } from './page';
import { inkRefFor, type ObjectRecord, type PageObject, type SerializedObject } from './pageObject';
import type { FlowItem } from './textFlow';

/** Version of the stored record. A record of another version reads as an empty clipboard. */
export const CLIPBOARD_VERSION = 1;

export type ClipboardKind = 'blocks' | 'canvas-items' | 'flow-items';

/** Where the content came from (kept in the record; "Дублировать" does not need it: it knows its original from the selection). */
export interface ClipboardSource {
  pageId: string;
  /** Ids of the copied objects on that page, as they were. */
  ids: string[];
}

/** Blocks copied as a whole: their serialized form, in z order, bottom first. */
export interface BlocksEntry {
  version: number;
  kind: 'blocks';
  source: ClipboardSource;
  /** ms since epoch at the time of copying. */
  copiedAt: number;
  objects: SerializedObject[];
}

/** Items of one kind of a canvas, as bytes of that kind. */
export interface ItemsBlob {
  kind: string;
  count: number;
  data: Uint8Array;
}

/**
 * Items of a canvas copied with the lasso. Their coordinates are relative to the top-left corner of the
 * frame of the selection (`from`), so a paste only shifts them; `from` is also where the frame was in
 * the source canvas (local coordinates); "Дублировать" puts its copy next to it when it is in sight.
 */
export interface CanvasItemsEntry {
  version: number;
  kind: 'canvas-items';
  /** `ids` holds the id of the source canvas, or of the annotation layer (strokes copied on the page, step 10.4). */
  source: ClipboardSource;
  copiedAt: number;
  from: Rect;
  groups: ItemsBlob[];
}

/**
 * Words of a text block (10.3), copied without loss and in the very form the block keeps them in a .wbpage:
 * `ink` is the .ink of the strokes of all the handwritten words, in flow order (every field of every point
 * and stroke, `quantStep` included), `flow` the flow file (the order of the words, the range of strokes and
 * the width of each handwritten word, the text of each typed one). Today one word is copied; the record holds
 * a list, and nothing that reads it assumes one. `source.ids` holds the id of the source text block.
 */
export interface FlowItemsEntry {
  version: number;
  kind: 'flow-items';
  source: ClipboardSource;
  copiedAt: number;
  ink: Uint8Array;
  flow: Uint8Array;
}

/** What the clipboard holds. */
export type ClipboardEntry = BlocksEntry | CanvasItemsEntry | FlowItemsEntry;

const own = (b: Uint8Array): Uint8Array => b.slice();

/**
 * The entry for blocks (null when there is nothing to copy: no objects, or only deleted
 * ones — a deleted object is never copied). The bytes are copied: later edits of the
 * block cannot reach the entry.
 */
export function blocksEntry(objects: readonly PageObject[], pageId: string, now: number): BlocksEntry | null {
  const live = objects.filter((o) => o.deletedAt === undefined).sort((a, b) => a.z - b.z);
  if (live.length === 0) return null;
  const serialized = live.map((o): SerializedObject => {
    const s = o.serialize();
    return { record: { ...s.record, bounds: { ...s.record.bounds } }, ink: own(s.ink), ...(s.flow ? { flow: own(s.flow) } : {}) };
  });
  return { version: CLIPBOARD_VERSION, kind: 'blocks', source: { pageId, ids: live.map((o) => o.id) }, copiedAt: now, objects: serialized };
}

/** Bounding rectangle of the blocks of the entry, in the page coordinates they were copied from; null for other kinds of entry. */
export function entryBounds(e: ClipboardEntry): Rect | null {
  return e.kind === 'blocks' ? unionRects(e.objects.filter((o) => o.record.deletedAt === undefined).map((o) => o.record.bounds)) : null;
}

/**
 * The entry for items of a canvas (null when there is nothing to copy, a kind is not registered or an item
 * cannot be put into bytes). `canvasId` is the canvas they are in. The items are stored relative to the
 * top-left corner of their common frame; the entry owns its bytes.
 */
export function canvasItemsEntry(groups: readonly ItemGroup[], pageId: string, canvasId: string, now: number): CanvasItemsEntry | null {
  const live = groups.filter((g) => g.items.length > 0);
  const from = groupsRect(live);
  if (!from || live.length === 0) return null;
  try {
    const blobs = shiftGroups(live, -from.x, -from.y).map((g): ItemsBlob => ({ kind: g.kind, count: g.items.length, data: canvasItemKind(g.kind)!.encode(g.items) }));
    return { version: CLIPBOARD_VERSION, kind: 'canvas-items', source: { pageId, ids: [canvasId] }, copiedAt: now, from, groups: blobs };
  } catch {
    return null;
  }
}

/** The items of the entry as they are in its bytes, relative to the corner of their frame (null when a kind is not registered or the bytes are damaged). */
export function decodeItems(e: CanvasItemsEntry): ItemGroup[] | null {
  try {
    const out: ItemGroup[] = [];
    for (const b of e.groups) {
      const k = canvasItemKind(b.kind);
      if (!k) return null;
      const items = k.decode(b.data);
      if (items.length !== b.count) return null;
      out.push({ kind: b.kind, items });
    }
    return out;
  } catch {
    return null;
  }
}

/** Items from `decodeItems` as they lie with the corner of their frame at `at` (local coordinates of the canvas that gets them). */
export function placeItems(relative: readonly ItemGroup[], at: Vec): ItemGroup[] {
  return shiftGroups(relative, at.x, at.y);
}

/**
 * The entry for words of the text block `blockId` (null when there are none, or they cannot be put into
 * bytes). The words are encoded the way the block saves its flow, so the entry owns its bytes.
 */
export function flowItemsEntry(items: readonly FlowItem[], pageId: string, blockId: string, now: number): FlowItemsEntry | null {
  if (items.length === 0) return null;
  try {
    return { version: CLIPBOARD_VERSION, kind: 'flow-items', source: { pageId, ids: [blockId] }, copiedAt: now, ink: encodeInk(flowStrokes(items)), flow: encodeFlow(items) };
  } catch {
    return null;
  }
}

/** The words of the entry as new objects (the strokes are read from the bytes anew every time); null when the bytes do not read or hold no word. */
export function decodeFlowItems(e: FlowItemsEntry): FlowItem[] | null {
  try {
    const items = parseFlow(e.flow, decodeInk(e.ink));
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

// ---------- bytes (IndexedDB) ----------

const MAGIC = [0x57, 0x42, 0x43, 0x42]; // "WBCB"

interface HeaderJson {
  version: number;
  kind: string;
  source: ClipboardSource;
  copiedAt: number;
  objects?: { record: ObjectRecord; ink: number; flow?: number }[];
  /** Entry of canvas items: the frame and the kinds of items with their sizes in bytes. */
  from?: Rect;
  groups?: { kind: string; count: number; bytes: number }[];
  /** Entry of words: sizes in bytes of the .ink and of the flow file. */
  ink?: number;
  flow?: number;
}

/** The entry as one byte string: magic, header length, header (JSON, UTF-8), then the blobs one after another. */
export function encodeEntry(e: ClipboardEntry): Uint8Array {
  const common = { version: e.version, kind: e.kind, source: e.source, copiedAt: e.copiedAt };
  let header: HeaderJson;
  let blobs: Uint8Array[];
  if (e.kind === 'blocks') {
    header = { ...common, objects: e.objects.map((o) => ({ record: o.record, ink: o.ink.length, ...(o.flow ? { flow: o.flow.length } : {}) })) };
    blobs = e.objects.flatMap((o) => (o.flow ? [o.ink, o.flow] : [o.ink]));
  } else if (e.kind === 'canvas-items') {
    header = { ...common, from: e.from, groups: e.groups.map((g) => ({ kind: g.kind, count: g.count, bytes: g.data.length })) };
    blobs = e.groups.map((g) => g.data);
  } else {
    header = { ...common, ink: e.ink.length, flow: e.flow.length };
    blobs = [e.ink, e.flow];
  }
  const head = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(8 + head.length + blobs.reduce((n, b) => n + b.length, 0));
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, head.length);
  out.set(head, 8);
  let at = 8 + head.length;
  for (const b of blobs) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

const isLen = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The entry from its bytes; null when they are not an entry of this version and a kind
 * that is implemented (garbage, damaged, written by a newer version, items of a kind this
 * version does not know): the clipboard is then empty.
 */
export function decodeEntry(bytes: Uint8Array): ClipboardEntry | null {
  try {
    if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) return null;
    const headLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
    if (8 + headLen > bytes.length) return null;
    const h: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(8, 8 + headLen)));
    if (typeof h !== 'object' || h === null) return null;
    const o = h as Record<string, unknown>;
    if (o.version !== CLIPBOARD_VERSION) return null;
    const src = o.source as Record<string, unknown> | null;
    if (typeof src !== 'object' || src === null || typeof src.pageId !== 'string' || !Array.isArray(src.ids) || !src.ids.every((i) => typeof i === 'string')) return null;
    if (!isNum(o.copiedAt)) return null;
    const source: ClipboardSource = { pageId: src.pageId, ids: src.ids as string[] };
    if (o.kind === 'blocks') return decodeBlocks(bytes, 8 + headLen, o, source);
    if (o.kind === 'canvas-items') return decodeCanvasItems(bytes, 8 + headLen, o, source);
    if (o.kind === 'flow-items') return decodeFlowEntry(bytes, 8 + headLen, o, source);
    return null;
  } catch {
    return null;
  }
}

function decodeBlocks(bytes: Uint8Array, start: number, o: Record<string, unknown>, source: ClipboardSource): BlocksEntry | null {
  if (!Array.isArray(o.objects) || o.objects.length === 0) return null;
  let at = start;
  const objects: SerializedObject[] = [];
  for (const [i, raw] of (o.objects as unknown[]).entries()) {
    const r = raw as Record<string, unknown> | null;
    if (typeof r !== 'object' || r === null || !isLen(r.ink) || (r.flow !== undefined && !isLen(r.flow))) return null;
    const record = parseObjectRecord(r.record, i);
    const ink = bytes.slice(at, (at += r.ink));
    const flow = r.flow === undefined ? undefined : bytes.slice(at, (at += r.flow as number));
    if (at > bytes.length) return null;
    objects.push(flow ? { record, ink, flow } : { record, ink });
  }
  if (at !== bytes.length) return null;
  return { version: CLIPBOARD_VERSION, kind: 'blocks', source, copiedAt: o.copiedAt as number, objects };
}

function decodeCanvasItems(bytes: Uint8Array, start: number, o: Record<string, unknown>, source: ClipboardSource): CanvasItemsEntry | null {
  const f = o.from as Record<string, unknown> | null;
  if (typeof f !== 'object' || f === null || !isNum(f.x) || !isNum(f.y) || !isNum(f.w) || !isNum(f.h) || f.w < 0 || f.h < 0) return null;
  if (source.ids.length !== 1 || !Array.isArray(o.groups) || o.groups.length === 0) return null;
  let at = start;
  const groups: ItemsBlob[] = [];
  for (const raw of o.groups as unknown[]) {
    const g = raw as Record<string, unknown> | null;
    if (typeof g !== 'object' || g === null || typeof g.kind !== 'string' || !isLen(g.count) || g.count === 0 || !isLen(g.bytes)) return null;
    const data = bytes.slice(at, (at += g.bytes));
    if (at > bytes.length) return null;
    groups.push({ kind: g.kind, count: g.count, data });
  }
  if (at !== bytes.length) return null;
  const e: CanvasItemsEntry = { version: CLIPBOARD_VERSION, kind: 'canvas-items', source, copiedAt: o.copiedAt as number, from: { x: f.x, y: f.y, w: f.w, h: f.h }, groups };
  return decodeItems(e) ? e : null; // a kind that is not registered, or bytes that do not read, are an empty clipboard
}

function decodeFlowEntry(bytes: Uint8Array, start: number, o: Record<string, unknown>, source: ClipboardSource): FlowItemsEntry | null {
  if (source.ids.length !== 1 || !isLen(o.ink) || !isLen(o.flow) || start + o.ink + o.flow !== bytes.length) return null;
  const ink = bytes.slice(start, start + o.ink);
  const flow = bytes.slice(start + o.ink, start + o.ink + o.flow);
  const e: FlowItemsEntry = { version: CLIPBOARD_VERSION, kind: 'flow-items', source, copiedAt: o.copiedAt as number, ink, flow };
  return decodeFlowItems(e) ? e : null; // a flow that does not read against its .ink is an empty clipboard
}

// ---------- paste ----------

/** An object to build on the page: its record (new id, z, time, place) and its content bytes. */
export interface PasteItem {
  record: ObjectRecord;
  ink: Uint8Array;
  flow?: Uint8Array;
}

/**
 * The objects of the entry as new ones: new ids (and the references to the id inside the
 * record: the content paths), z from `z` up in the original order, updatedAt `now`, moved by
 * (dx, dy); the content is the same bytes. Deleted objects are not pasted.
 */
export function pasteItems(e: ClipboardEntry, o: { makeId: () => string; z: number; now: number; dx: number; dy: number }): PasteItem[] {
  if (e.kind !== 'blocks') return [];
  return e.objects
    .filter((s) => s.record.deletedAt === undefined)
    .map((s, i): PasteItem => {
      const id = o.makeId();
      const old = s.record.id;
      const ref = (r: string) => r.split(old).join(id);
      const b = s.record.bounds;
      const { deletedAt: _gone, ...rest } = s.record;
      const record: ObjectRecord = {
        ...rest,
        id,
        bounds: { x: b.x + o.dx, y: b.y + o.dy, w: b.w, h: b.h },
        z: o.z + i,
        updatedAt: o.now,
        inkRef: s.record.inkRef ? ref(s.record.inkRef) : inkRefFor(id),
        ...(s.record.flowRef !== undefined ? { flowRef: ref(s.record.flowRef) } : {}),
      };
      return { record, ink: s.ink, ...(s.flow ? { flow: s.flow } : {}) };
    });
}

// ---------- where to paste ----------

/** A pasted block lands this far right and down from its original (page units): about the height of a caption line. */
export const PASTE_OFFSET = 48;
/** How many steps of PASTE_OFFSET are tried when the place is taken by a copy already. */
const MAX_CASCADE = 50;

/**
 * Top-left corner for pasted content of `size`: the centre of `view` (the visible area of the
 * page between the panels), or, with an `anchor` (the original in sight), PASTE_OFFSET right and
 * down from it. A place where a block already begins (a copy pasted before) is skipped: the
 * next step along the same diagonal is taken. Null when the content would not fit the page
 * there (`fits`, the ceiling of the page, Р-6.2): nothing is placed then.
 */
export function pastePosition(size: { w: number; h: number }, view: Rect, anchor: Rect | null, taken: readonly Rect[], fits: (r: Rect) => boolean): Vec | null {
  const base: Vec = anchor
    ? { x: anchor.x + PASTE_OFFSET, y: anchor.y + PASTE_OFFSET }
    : { x: Math.round(view.x + view.w / 2 - size.w / 2), y: Math.round(view.y + view.h / 2 - size.h / 2) };
  for (let k = 0; k < MAX_CASCADE; k++) {
    const p = { x: base.x + k * PASTE_OFFSET, y: base.y + k * PASTE_OFFSET };
    if (taken.some((r) => Math.abs(r.x - p.x) < 1 && Math.abs(r.y - p.y) < 1)) continue;
    return fits({ x: p.x, y: p.y, w: size.w, h: size.h }) ? p : null;
  }
  return null;
}

export const rectsIntersect = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// ---------- where to paste items of a canvas (local coordinates, deep zoom) ----------

/**
 * A pasted copy lands this far right and down from its original, in SCREEN px: the step is the same at every
 * depth of the canvas (in local units it is this divided by the scale of the camera).
 */
export const ITEMS_OFFSET_PX = 24;

/**
 * The factor a paste into a canvas is shrunk by (step 10.4, Р-10.2): 1 when content of `size` fits `view`, else the
 * largest factor at which it does, the same on both axes. Never above 1: a paste does not enlarge.
 */
export function fitScale(size: { w: number; h: number }, view: { w: number; h: number }): number {
  const k = Math.min(1, view.w / size.w, view.h / size.h);
  return k > 0 ? k : 1; // an empty view or size gives nothing to fit into
}

/**
 * Where the top-left corner of the frame of pasted items goes, local coordinates: the centre of `view` (the
 * visible inner area of the canvas at the current depth), or, with an `anchor` (the original in sight), one
 * `step` right and down from it. A place where the same items already lie (a copy pasted before: `taken`) is
 * skipped along the diagonal, `step` at a time. There is no ceiling inside a canvas, so a place is always found.
 */
export function itemsPosition(size: { w: number; h: number }, view: Rect, anchor: Vec | null, step: number, taken: (p: Vec) => boolean): Vec {
  const base: Vec = anchor ? { x: anchor.x + step, y: anchor.y + step } : { x: view.x + view.w / 2 - size.w / 2, y: view.y + view.h / 2 - size.h / 2 };
  let p = base;
  for (let k = 0; k < MAX_CASCADE; k++) {
    p = { x: base.x + k * step, y: base.y + k * step };
    if (!taken(p)) return p;
  }
  return p;
}
