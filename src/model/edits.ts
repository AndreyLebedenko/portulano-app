// Page-scope edits as undoable commands (Р-6.10, М-4, М-6): create, delete, move
// and resize a block; pasting canvas items into a canvas or onto the page and moving annotation strokes into
// a new canvas (Р-10.2); and the text-block edits of its flow (Р-5.4: a word or a phrase inserted, a word deleted, replaced, split in two; step 3.5: a typed word is a TextWord in the same edits).
// Each function applies the edit to the model and returns the command to record
// (null when nothing changed or the edit was refused).

import { strokeBBox, translateStroke, type Stroke } from '../ink/stroke';
import type { Rect, Vec } from '../view/camera';
import { ANNOTATIONS_KEY, bboxToRect } from './annotations';
import type { CanvasObject } from './canvasObject';
import { addGroups, groupsGoOnPage, groupsRect, scaleGroups, type ItemGroup } from './canvasItems';
import { decodeItems, entryBounds, pasteItems, placeItems, type ClipboardEntry } from './clipboard';
import { unionRects } from './growth';
import { StrokesEdit, type CanvasEdit, type Command, type History, type StrokeLayer } from './history';
import { decodeInk } from '../ink/codec';
import { reviveObject } from './objectKinds';
import type { Block, Page } from './page';
import { MIN_BLOCK_H, MIN_BLOCK_W } from './placement';
import { LINE_HEIGHT, NEW_TEXT_W, type FlowItem, type InkGlyph } from './textFlow';
import type { TextObject } from './textObject';

const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

function sameStrokes(a: readonly Stroke[], b: readonly Stroke[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/** Records a stroke-list edit already applied to `layer`; null when the list did not change. */
export function strokesEdit(target: string, layer: StrokeLayer, before: readonly Stroke[], after: readonly Stroke[]): StrokesEdit | null {
  return sameStrokes(before, after) ? null : new StrokesEdit(target, layer, before, after);
}

/** New empty canvas; null when it would push the page past the ceiling. */
export function createBlock(page: Page, rect: Rect): { obj: CanvasObject; cmd: Command } | null {
  const obj = page.addCanvas(rect);
  if (!obj) return null;
  return {
    obj,
    cmd: { target: obj.id, undo: () => page.deleteObject(obj), redo: () => page.restoreObject(obj) },
  };
}

/** New empty text block (one line, NEW_TEXT_W wide) centred at `c`; null when it would push the page past the ceiling. */
export function createText(page: Page, c: { x: number; y: number }): { obj: TextObject; cmd: Command } | null {
  const obj = page.addText({ x: c.x - NEW_TEXT_W / 2, y: c.y - LINE_HEIGHT / 2 });
  if (!obj) return null;
  return {
    obj,
    cmd: { target: obj.id, undo: () => page.deleteObject(obj), redo: () => page.restoreObject(obj) },
  };
}

/** Deletion = deletedAt tombstone; undo clears it. */
export function deleteBlock(page: Page, obj: Block): Command {
  page.deleteObject(obj);
  return { target: obj.id, undo: () => page.restoreObject(obj), redo: () => page.deleteObject(obj) };
}

/**
 * Pastes the blocks of a clipboard entry as new ones with their top-left corner (the corner of
 * their common rectangle) at `at`: new ids, z above everything, content byte for byte the same
 * (clipboard.ts). ONE command: undo takes them all off the page, redo brings them back. Null
 * when the entry holds no live block or the page would grow past the ceiling (nothing changes then).
 */
export function pasteBlocks(page: Page, entry: ClipboardEntry, at: Vec): { objs: Block[]; cmd: Command } | null {
  const b = entryBounds(entry);
  if (!b) return null;
  const dx = at.x - b.x;
  const dy = at.y - b.y;
  if (!page.canPlace({ x: at.x, y: at.y, w: b.w, h: b.h })) return null;
  const env = { errors: [], clock: page.clock, decode: decodeInk, measure: page.measure };
  const items = pasteItems(entry, { makeId: page.makeId, z: page.nextZ(), now: page.clock(), dx, dy });
  const objs = items.map((i) => reviveObject(i.record, { ink: i.ink, flow: i.flow }, env));
  for (const o of objs) page.adopt(o);
  const first = objs[0]!;
  return {
    objs,
    cmd: {
      target: first.id,
      targets: objs.map((o) => o.id),
      undo: () => objs.forEach((o) => page.deleteObject(o)),
      redo: () => objs.forEach((o) => page.restoreObject(o)),
    },
  };
}

/**
 * Pastes the canvas items of a clipboard entry into `canvas` with the top-left corner of their frame at `at`
 * (local coordinates of the canvas): the items are new objects, `scale` times the size they were copied at (1:
 * the bytes are the same). ONE command in the history of the canvas: undo takes them all out, redo brings them
 * back. Null when the entry holds no items, its bytes do not read, or the canvas is read-only (nothing changes then).
 */
export function pasteCanvasItems(canvas: CanvasObject, entry: ClipboardEntry, at: Vec, scale = 1): { groups: ItemGroup[]; cmd: CanvasEdit } | null {
  if (entry.kind !== 'canvas-items' || canvas.broken) return null;
  const relative = decodeItems(entry);
  if (!relative) return null;
  const groups = placeItems(scaleGroups(relative, scale), at);
  const cmd = addGroups(canvas, groups);
  return cmd ? { groups, cmd } : null;
}

/**
 * Pastes the canvas items of a clipboard entry onto the page itself, into the annotation layer, with the top-left
 * corner of their frame at `at` (page coordinates), at the size they have. ONE command in the history of the page.
 * Null when the entry holds no items or an item that cannot lie on the page, the layer is read-only, or the page
 * would grow past the ceiling (nothing changes then).
 */
export function pasteAnnotationItems(page: Page, entry: ClipboardEntry, at: Vec): { groups: ItemGroup[]; cmd: CanvasEdit } | null {
  if (entry.kind !== 'canvas-items' || page.annotations.broken) return null;
  const relative = decodeItems(entry);
  if (!relative || !groupsGoOnPage(relative)) return null;
  const groups = placeItems(relative, at);
  const rect = groupsRect(groups);
  if (!rect || !page.canPlace(rect)) return null;
  const cmd = addGroups(page.annotations, groups);
  return cmd ? { groups, cmd } : null;
}

/** Margin around the strokes inside a canvas made from them, page units. */
export const INK_CANVAS_PAD = 24;

/**
 * The block of a canvas made around `strokes` (page coordinates; at least one): their frame with INK_CANVAS_PAD
 * around, not smaller than the smallest block (a small drawing is centred in it). The origin is a whole page
 * unit, so the strokes keep their exact places when they become local to it.
 */
export function canvasRectAround(strokes: readonly Stroke[]): Rect {
  const u = unionRects(strokes.map((s) => bboxToRect(strokeBBox(s))))!;
  const span = (lo: number, len: number, min: number): [number, number] => {
    const a = Math.floor(lo - INK_CANVAS_PAD);
    const size = Math.ceil(lo + len + INK_CANVAS_PAD) - a;
    return size >= min ? [a, size] : [a - Math.floor((min - size) / 2), min];
  };
  const [x, w] = span(u.x, u.w, MIN_BLOCK_W);
  const [y, h] = span(u.y, u.h, MIN_BLOCK_H);
  return { x, y, w, h };
}

/**
 * "В новый canvas" (Р-10.2): the `picked` annotation strokes move into a new canvas around them and stay where
 * they are on the screen (local coordinates = page units from the origin of the block); colour, width and
 * pressure do not change. ONE command: undo gives the annotations back exactly as they were and takes the block
 * off the page. Null when none of the strokes is an annotation, the layer is read-only or the block would push
 * the page past the ceiling (nothing changes then).
 */
export function annotationsToCanvas(page: Page, picked: ReadonlySet<Stroke>): { obj: CanvasObject; cmd: Command } | null {
  const layer = page.annotations;
  if (layer.broken) return null;
  const before = layer.strokes;
  const moved = before.filter((s) => picked.has(s));
  if (moved.length === 0) return null;
  const after = before.filter((s) => !picked.has(s));
  const rect = canvasRectAround(moved);
  const obj = page.addCanvas(rect); // the ceiling: the block covers the strokes, wherever they are now
  if (!obj) return null;
  obj.setStrokes(moved.map((s) => translateStroke(s, -rect.x, -rect.y)));
  layer.setStrokes(after);
  return {
    obj,
    cmd: {
      target: obj.id,
      targets: [obj.id, ANNOTATIONS_KEY],
      undo: () => {
        layer.setStrokes(before);
        page.deleteObject(obj);
      },
      redo: () => {
        page.restoreObject(obj);
        layer.setStrokes(after);
      },
    },
  };
}

/** Moves the block (content and contentHash unchanged). */
export function moveBlock(obj: Block, to: Rect): Command | null {
  const from = { ...obj.bounds };
  if (sameRect(from, to)) return null;
  obj.setBounds(to);
  return { target: obj.id, undo: () => obj.setBounds(from), redo: () => obj.setBounds(to) };
}

/**
 * Shifts strokes by a fixed offset and back, remembering every pair, so a stroke
 * shifted forth and back is the very same object (exact float64 values and
 * contentHash after undo).
 */
class Shift {
  private readonly fwd = new WeakMap<Stroke, Stroke>();
  private readonly back = new WeakMap<Stroke, Stroke>();

  constructor(
    readonly dx: number,
    readonly dy: number,
  ) {}

  forward = (s: Stroke): Stroke => {
    let t = this.fwd.get(s);
    if (!t) {
      t = translateStroke(s, this.dx, this.dy);
      this.fwd.set(s, t);
      this.back.set(t, s);
    }
    return t;
  };

  backward = (t: Stroke): Stroke => {
    let s = this.back.get(t);
    if (!s) {
      s = translateStroke(t, -this.dx, -this.dy);
      this.back.set(t, s);
      this.fwd.set(s, t);
    }
    return s;
  };
}

function translateOutline(o: Float64Array, dx: number, dy: number): Float64Array {
  const out = new Float64Array(o.length);
  for (let i = 0; i < o.length; i += 2) {
    out[i] = o[i]! + dx;
    out[i + 1] = o[i + 1]! + dy;
  }
  return out;
}

/** The block's canvas history at the time of the (re)do — it may be created after the resize. */
export type CanvasHistoryOf = () => History<CanvasEdit> | undefined;

/** Replaces the canvas strokes by `f` of each, carrying cached outlines over (they are translation-invariant). */
function shiftContent(obj: CanvasObject, f: (s: Stroke) => Stroke, dx: number, dy: number, history: CanvasHistoryOf): void {
  const next = obj.strokes.map((s) => {
    const t = f(s);
    const o = obj.outlines.peek(s);
    if (o && !obj.outlines.has(t)) obj.outlines.put(t, translateOutline(o, dx, dy));
    return t;
  });
  obj.setStrokes(next);
  for (const c of history()?.all() ?? []) c.remap(f);
}

/**
 * Resizes the block. The drawing stays where it is on the page: when the left or
 * top edge moves by d, the strokes move by −d in local coordinates (float64 point
 * addition; the .ink format and quantStep are unchanged), and the canvas history
 * of the block follows. Null when the rectangle did not change. A read-only
 * (undecodable) block cannot be resized at its left/top edge — the caller checks.
 */
export function resizeBlock(obj: Block, to: Rect, history: CanvasHistoryOf = () => undefined): Command | null {
  const from = { ...obj.bounds };
  if (sameRect(from, to)) return null;
  if (obj.kind === 'text') return moveBlock(obj, to); // the flow is relative to the block: nothing to shift
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const shifts = dx !== 0 || dy !== 0;
  if (shifts && obj.broken) throw new Error(`canvas ${obj.id} is read-only: its content cannot be shifted`);
  const shift = new Shift(dx, dy);
  const redo = () => {
    obj.setBounds(to);
    if (shifts) shiftContent(obj, shift.forward, dx, dy, history);
  };
  const undo = () => {
    obj.setBounds(from);
    if (shifts) shiftContent(obj, shift.backward, -dx, -dy, history);
  };
  redo();
  return { target: obj.id, undo, redo };
}

/** Does resizing `obj` to `to` need its content shifted (left/top edge moved)? */
export function resizeShiftsContent(obj: Block, to: Rect): boolean {
  return obj.kind === 'canvas' && (obj.bounds.x !== to.x || obj.bounds.y !== to.y);
}

/**
 * Text-block flow edit (step 3.2: insert at an index, delete, replace): undo restores
 * the exact item list before, redo the one after. `cursorUndo` / `cursorRedo` are
 * the cursor gaps that make sense after the undo / redo (at the place of the edit).
 */
export class FlowEdit implements Command {
  constructor(
    readonly obj: TextObject,
    private readonly before: readonly FlowItem[],
    private readonly after: readonly FlowItem[],
    readonly cursorUndo: number = before.length,
    readonly cursorRedo: number = after.length,
  ) {}

  get target(): string {
    return this.obj.id;
  }

  undo(): void {
    this.obj.setItems(this.before);
  }

  redo(): void {
    this.obj.setItems(this.after);
  }
}

/**
 * Applies a new item list as one step. Null when the block is read-only, or when the
 * new list makes the block taller and the page would grow past the ceiling (nothing
 * changes then). A list that does not grow the block is never refused.
 */
function flowEdit(page: Page, obj: TextObject, after: readonly FlowItem[], cursorUndo: number, cursorRedo: number): FlowEdit | null {
  if (obj.broken) return null;
  const before = obj.items;
  const b = obj.committedBounds; // a typed word being typed (the draft) is not content: the ceiling is checked against the saved flow
  const h = obj.heightFor(b.w, after);
  if (h > b.h && !page.canPlace({ ...b, h })) return null;
  obj.setItems(after);
  return new FlowEdit(obj, before, after, cursorUndo, cursorRedo);
}

/**
 * Inserts the words of one pass (handwritten, or one typed word) into gap `index` (0…N) as ONE step
 * (undo takes them all out); null when refused (see flowEdit), there are no words, or the index is out of range.
 */
export function insertWords(page: Page, obj: TextObject, index: number, glyphs: readonly FlowItem[]): FlowEdit | null {
  const items = obj.items;
  if (glyphs.length === 0 || !Number.isInteger(index) || index < 0 || index > items.length) return null;
  return flowEdit(page, obj, [...items.slice(0, index), ...glyphs, ...items.slice(index)], index, index + glyphs.length);
}

/** Inserts a word into gap `index` (0…N); null when refused (see flowEdit) or the index is out of range. */
export function insertWord(page: Page, obj: TextObject, index: number, glyph: InkGlyph): FlowEdit | null {
  return insertWords(page, obj, index, [glyph]);
}

/**
 * Puts the words of a clipboard entry (already read from it, decodeFlowItems) into the flow of `obj` as ONE step:
 * into gap `at` (0…N), or, with `replace`, in place of word `at`. The very edits of the pen and the keyboard are
 * used (insertWords, replaceWithWords), so the ceiling of the page, wrapping and undo are theirs; the cursor of an
 * undo or redo goes where those put it. Null when refused (see flowEdit), there are no words, or `at` is out of range.
 */
export function pasteFlowItems(page: Page, obj: TextObject, items: readonly FlowItem[], at: number, replace: boolean): FlowEdit | null {
  return replace ? replaceWithWords(page, obj, at, items) : insertWords(page, obj, at, items);
}

/** Appends a word to the end of the flow. */
export function appendWord(page: Page, obj: TextObject, glyph: InkGlyph): FlowEdit | null {
  return insertWord(page, obj, obj.items.length, glyph);
}

/** Deletes word `index`; always possible (a block never grows from it) except for a read-only block. */
export function deleteWord(page: Page, obj: TextObject, index: number): FlowEdit | null {
  const items = obj.items;
  if (!Number.isInteger(index) || index < 0 || index >= items.length) return null;
  return flowEdit(page, obj, [...items.slice(0, index), ...items.slice(index + 1)], index + 1, index);
}

/** Replaces word `index` by the words of one pass as ONE step; null when refused (see flowEdit), there are no words, or the index is out of range. */
export function replaceWithWords(page: Page, obj: TextObject, index: number, glyphs: readonly FlowItem[]): FlowEdit | null {
  const items = obj.items;
  if (glyphs.length === 0 || !Number.isInteger(index) || index < 0 || index >= items.length) return null;
  return flowEdit(page, obj, [...items.slice(0, index), ...glyphs, ...items.slice(index + 1)], index + 1, index + glyphs.length);
}

/** Replaces word `index` by `glyph`; null when refused (see flowEdit) or the index is out of range. */
export function replaceWord(page: Page, obj: TextObject, index: number, glyph: InkGlyph): FlowEdit | null {
  return replaceWithWords(page, obj, index, [glyph]);
}

/**
 * Splits the handwritten word `index` into `parts` (two or more, in order; see splitGlyph) as ONE step:
 * undo gives the whole word back, redo cuts it again. The cursor goes after the first part
 * (into the new space) on redo and after the restored word on undo. Null when refused (see
 * flowEdit; the parts are wider together with the spaces, so the block may grow), fewer than
 * two parts, the index is out of range, or the item is not a handwritten word.
 */
export function splitWord(page: Page, obj: TextObject, index: number, parts: readonly InkGlyph[]): FlowEdit | null {
  const items = obj.items;
  if (parts.length < 2 || !Number.isInteger(index) || index < 0 || index >= items.length || items[index]!.type !== 'ink') return null;
  return flowEdit(page, obj, [...items.slice(0, index), ...parts, ...items.slice(index + 1)], index + 1, index + 1);
}
