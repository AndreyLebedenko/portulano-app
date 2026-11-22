// Page-scope edits as undoable commands (Р-6.10, М-4, М-6): create, delete, move
// and resize a block; and the text-block edit of its flow (Р-5.4: a word appended).
// Each function applies the edit to the model and returns the command to record
// (null when nothing changed or the edit was refused).

import { translateStroke, type Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';
import type { CanvasObject } from './canvasObject';
import { StrokesEdit, type Command, type History, type StrokeLayer } from './history';
import type { Block, Page } from './page';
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
export type CanvasHistoryOf = () => History<StrokesEdit> | undefined;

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

/** Text-block flow edit: undo restores the exact item list before, redo the one after. */
export class FlowEdit implements Command {
  constructor(
    readonly obj: TextObject,
    private readonly before: readonly FlowItem[],
    private readonly after: readonly FlowItem[],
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
 * Appends a word to the end of the flow (step 3.1: no cursor yet). Null when the
 * grown block would push the page past the ceiling: the word is not inserted.
 */
export function appendWord(page: Page, obj: TextObject, glyph: InkGlyph): FlowEdit | null {
  if (obj.broken) return null;
  const before = obj.items;
  const after = [...before, glyph];
  const b = obj.bounds;
  if (!page.canPlace({ ...b, h: obj.heightFor(b.w, after) })) return null;
  obj.setItems(after);
  return new FlowEdit(obj, before, after);
}
