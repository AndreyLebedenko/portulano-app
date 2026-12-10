// Items of a canvas (step 10.2, Р-10.1, М-31): the general type of what a canvas holds and the lasso copies.
// Today the only kind is a stroke; an image underlay (after the MVP) will be a second kind. The clipboard
// (clipboard.ts), its paste (edits.ts) and its controller know nothing about the kinds: every kind registers
// here what is needed to copy it — where it is, how to shift and scale it, how to put it into bytes and back,
// whether the canvas holds it, how to add it to the canvas as an edit and how to draw it (the picture for the
// system clipboard). A kind that can also lie on the page itself (strokes, in the annotation layer, step 10.4)
// says so with `onPage`. The one place that knows the "stroke" kind is the registration at the end of this file.
//
// Items travel in groups of one kind (`ItemGroup`): a selection of a canvas is a list of groups.

import { decodeInk, encodeInk } from '../ink/codec';
import { scaleStroke, strokeBBox, translateStroke, type BBox, type Stroke } from '../ink/stroke';
import { OutlineCache, drawStrokesCulled } from '../app/render';
import type { Camera, Rect } from '../view/camera';
import { StrokesEdit, type CanvasEdit } from './history';

/** Items of one kind. */
export interface ItemGroup {
  kind: string;
  items: unknown[];
}

/** What items are added to: a canvas, or the annotation layer of the page (kinds with `onPage` only). */
export interface ItemSheet {
  /** The target of the history step and of saving. */
  readonly id: string;
  readonly strokes: readonly Stroke[];
  setStrokes(strokes: readonly Stroke[]): void;
}

export interface CanvasItemKind<T = unknown> {
  readonly kind: string;
  /** Can the item lie on the page itself, in the annotation layer? */
  readonly onPage?: boolean;
  /** Rectangle the item occupies, local coordinates of the canvas. */
  bounds(item: T): BBox;
  /** The item shifted by (dx, dy) local units; everything else is the same. */
  translate(item: T, dx: number, dy: number): T;
  /** The item `k` times the size, about the origin (its own sizes, like the width of a line, scaled with it). */
  scale(item: T, k: number): T;
  /** The items as bytes (the stroke kind: an .ink file, the same as in a page) and back. */
  encode(items: readonly T[]): Uint8Array;
  decode(bytes: Uint8Array): T[];
  /** Does the sheet hold this item (equal up to the precision the bytes keep)? */
  has(sheet: ItemSheet, item: T): boolean;
  /** Adds the items to the sheet (applied at once) and returns the edit that undoes and redoes it. */
  add(sheet: ItemSheet, items: readonly T[]): CanvasEdit;
  /** Draws the items with the camera local → screen, only inside `clip` (screen). */
  draw(ctx: CanvasRenderingContext2D, items: readonly T[], cam: Camera, clip: Rect): void;
}

/** Kind of a stroke: the only kind of canvas item for now. */
export const STROKE_KIND = 'stroke';

const kinds = new Map<string, CanvasItemKind>();

/** Registers (or replaces) a kind of canvas item. */
export function registerCanvasItemKind<T>(k: CanvasItemKind<T>): void {
  kinds.set(k.kind, k as unknown as CanvasItemKind);
}

/** Removes a kind (tests that register an extra kind clean up after themselves). */
export function unregisterCanvasItemKind(kind: string): void {
  kinds.delete(kind);
}

export function canvasItemKind(kind: string): CanvasItemKind | undefined {
  return kinds.get(kind);
}

/** Rectangle around the items of all the groups (local coordinates); null when there are none or a kind is not registered. */
export function groupsRect(groups: readonly ItemGroup[]): Rect | null {
  let b: BBox | null = null;
  for (const g of groups) {
    const k = kinds.get(g.kind);
    if (!k) return null;
    for (const item of g.items) {
      const r = k.bounds(item);
      b = b ? { minX: Math.min(b.minX, r.minX), minY: Math.min(b.minY, r.minY), maxX: Math.max(b.maxX, r.maxX), maxY: Math.max(b.maxY, r.maxY) } : r;
    }
  }
  if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return null;
  return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

/** The groups shifted by (dx, dy). A kind that is not registered keeps its items as they are (nothing here can shift them). */
export function shiftGroups(groups: readonly ItemGroup[], dx: number, dy: number): ItemGroup[] {
  return groups.map((g) => {
    const k = kinds.get(g.kind);
    return { kind: g.kind, items: k ? g.items.map((i) => k.translate(i, dx, dy)) : g.items.slice() };
  });
}

/** The groups `s` times the size, about the origin; with 1 nothing is copied. A kind that is not registered keeps its items. */
export function scaleGroups(groups: readonly ItemGroup[], s: number): ItemGroup[] {
  return groups.map((g) => {
    const k = kinds.get(g.kind);
    return { kind: g.kind, items: k && s !== 1 ? g.items.map((i) => k.scale(i, s)) : g.items.slice() };
  });
}

/** Can all the groups lie on the page itself (in the annotation layer)? */
export function groupsGoOnPage(groups: readonly ItemGroup[]): boolean {
  return groups.every((g) => kinds.get(g.kind)?.onPage === true);
}

/** Does the sheet hold all the items of the groups? */
export function canvasHasGroups(sheet: ItemSheet, groups: readonly ItemGroup[]): boolean {
  return groups.every((g) => {
    const k = kinds.get(g.kind);
    return !!k && g.items.every((i) => k.has(sheet, i));
  });
}

/** Several edits as one step of the history: undone in reverse order. */
class CompositeEdit implements CanvasEdit {
  constructor(
    readonly target: string,
    private readonly parts: readonly CanvasEdit[],
  ) {}
  undo(): void {
    for (let i = this.parts.length - 1; i >= 0; i--) this.parts[i]!.undo();
  }
  redo(): void {
    for (const p of this.parts) p.redo();
  }
  remap(f: (s: Stroke) => Stroke): void {
    for (const p of this.parts) p.remap(f);
  }
}

/** Adds the groups to the sheet as ONE edit (null when there is nothing to add). */
export function addGroups(sheet: ItemSheet, groups: readonly ItemGroup[]): CanvasEdit | null {
  const parts: CanvasEdit[] = [];
  for (const g of groups) {
    const k = kinds.get(g.kind);
    if (!k || g.items.length === 0) continue;
    parts.push(k.add(sheet, g.items));
  }
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : new CompositeEdit(sheet.id, parts);
}

// ---------- the kind "stroke" ----------

/** Two strokes are the same when their style is and every point is within the quantization step (the bytes keep that much). */
function sameStroke(a: Stroke, b: Stroke): boolean {
  if (a.tool !== b.tool || a.color !== b.color || a.width !== b.width || a.points.length !== b.points.length) return false;
  const tol = Math.max(a.quantStep, b.quantStep);
  return a.points.every((p, i) => Math.abs(p.x - b.points[i]!.x) <= tol && Math.abs(p.y - b.points[i]!.y) <= tol);
}

registerCanvasItemKind<Stroke>({
  kind: STROKE_KIND,
  bounds: strokeBBox,
  onPage: true,
  translate: translateStroke,
  scale: (s, k) => scaleStroke(s, 0, 0, k, k), // width and quantStep as the resize of the lasso has them
  encode: encodeInk,
  decode: decodeInk,
  has: (sheet, s) => sheet.strokes.some((k) => sameStroke(k, s)),
  add(sheet, strokes) {
    const before = sheet.strokes;
    sheet.setStrokes([...before, ...strokes]);
    return new StrokesEdit(sheet.id, sheet, before, sheet.strokes);
  },
  draw(ctx, strokes, cam, clip) {
    const outlines = new OutlineCache();
    drawStrokesCulled(ctx, strokes, cam, clip, (s) => outlines.get(s));
  },
});
