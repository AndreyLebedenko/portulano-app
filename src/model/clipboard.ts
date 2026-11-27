// The application clipboard (Р-10.1, М-31): one last record that holds what was copied
// without loss, survives a restart and a change of page, and is built on the general
// object interface (Р-6.5): for a block the data is exactly what the block gives for
// .wbpage (its manifest record, .ink and flow — PageObject.serialize()), and a pasted
// block is built from them by the same reviver as a block of an opened page
// (objectKinds.ts). Nothing here knows which kinds of object exist, so a new kind (an
// image, after the MVP) is copied and pasted by implementing PageObject and registering
// its reviver, with no change to this file.
//
// Kinds of content: `blocks` is implemented (10.1); `canvas-items` (strokes of a lasso,
// 10.2, later images of a canvas) and `flow-items` (a word of a text block, 10.3) are
// declared so that the stored record does not change when they come: a stored record of
// a kind that is not implemented yet reads as an empty clipboard.
//
// Pure functions, no DOM; the IndexedDB side is app/clipboardStore.ts.

import type { Rect, Vec } from '../view/camera';
import { unionRects } from './growth';
import { parseObjectRecord } from './page';
import { inkRefFor, type ObjectRecord, type PageObject, type SerializedObject } from './pageObject';

/** Version of the stored record. A record of another version reads as an empty clipboard. */
export const CLIPBOARD_VERSION = 1;

export type ClipboardKind = 'blocks' | 'canvas-items' | 'flow-items';

/** Where the content came from (to put a pasted copy next to its original when it is in sight). */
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

/** What the clipboard holds (the kinds of 10.2 and 10.3 will join this union). */
export type ClipboardEntry = BlocksEntry;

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

/** Bounding rectangle of the blocks of the entry, in the page coordinates they were copied from. */
export function entryBounds(e: ClipboardEntry): Rect | null {
  return unionRects(e.objects.filter((o) => o.record.deletedAt === undefined).map((o) => o.record.bounds));
}

// ---------- bytes (IndexedDB) ----------

const MAGIC = [0x57, 0x42, 0x43, 0x42]; // "WBCB"

interface HeaderJson {
  version: number;
  kind: string;
  source: ClipboardSource;
  copiedAt: number;
  objects: { record: ObjectRecord; ink: number; flow?: number }[];
}

/** The entry as one byte string: magic, header length, header (JSON, UTF-8), then the blobs one after another. */
export function encodeEntry(e: ClipboardEntry): Uint8Array {
  const header: HeaderJson = {
    version: e.version,
    kind: e.kind,
    source: e.source,
    copiedAt: e.copiedAt,
    objects: e.objects.map((o) => ({ record: o.record, ink: o.ink.length, ...(o.flow ? { flow: o.flow.length } : {}) })),
  };
  const head = new TextEncoder().encode(JSON.stringify(header));
  const blobs = e.objects.flatMap((o) => (o.flow ? [o.ink, o.flow] : [o.ink]));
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

/**
 * The entry from its bytes; null when they are not an entry of this version and a kind
 * that is implemented (garbage, damaged, written by a newer version): the clipboard is then empty.
 */
export function decodeEntry(bytes: Uint8Array): ClipboardEntry | null {
  try {
    if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) return null;
    const headLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
    if (8 + headLen > bytes.length) return null;
    const h: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(8, 8 + headLen)));
    if (typeof h !== 'object' || h === null) return null;
    const o = h as Record<string, unknown>;
    if (o.version !== CLIPBOARD_VERSION || o.kind !== 'blocks') return null;
    const src = o.source as Record<string, unknown> | null;
    if (typeof src !== 'object' || src === null || typeof src.pageId !== 'string' || !Array.isArray(src.ids) || !src.ids.every((i) => typeof i === 'string')) return null;
    if (typeof o.copiedAt !== 'number' || !Number.isFinite(o.copiedAt) || !Array.isArray(o.objects) || o.objects.length === 0) return null;
    let at = 8 + headLen;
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
    return { version: CLIPBOARD_VERSION, kind: 'blocks', source: { pageId: src.pageId, ids: src.ids as string[] }, copiedAt: o.copiedAt, objects };
  } catch {
    return null;
  }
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

/** The original of the entry as it is now on this page (its live blocks together); null when it is not there (another page, deleted). */
export function originalBounds(e: ClipboardEntry, page: { pageId: string; find(id: string): { deletedAt: number | undefined; bounds: Rect } | undefined }): Rect | null {
  if (e.source.pageId !== page.pageId || e.source.ids.length === 0) return null;
  const rects: Rect[] = [];
  for (const id of e.source.ids) {
    const o = page.find(id);
    if (!o || o.deletedAt !== undefined) return null;
    rects.push(o.bounds);
  }
  return unionRects(rects);
}

export const rectsIntersect = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
