// Rich-text block (Р-6.3, М-11): a flow of words on ruled lines. Implements
// PageObject. The height is not free: it is the number of laid-out lines × the
// line height (at least one line); the user changes only x, y and the width.
// Content = the flow (flowFormat.ts) + the strokes of its InkGlyphs (one .ink in
// glyph coordinates). The item list is replaced, never mutated, on every edit.
//
// Outside focus the block is drawn as vectors at every page scale: a word is a
// few strokes with cached outlines, culled by line. When a line is only a few
// pixels high the words are drawn as grey bars instead (LOD without previews).

import { encodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import { OutlineCache, drawStroke, intersectRect, rectToScreen } from '../app/render';
import { rectContains, type Camera, type Rect, type Vec } from '../view/camera';
import { CANVAS_BG, FRAME_COLOR } from './canvasObject';
import { encodeFlow, flowRefFor, flowStrokes } from './flowFormat';
import { fnv1a64 } from './hash';
import { inkRefFor, type IndexFragment, type ObjectRecord, type RenderLod, type PageObject, type SerializedObject } from './pageObject';
import {
  BASELINE,
  LINE_HEIGHT,
  TEXT_FONT_SIZE,
  X_HEIGHT,
  approxTextWidth,
  baselineY,
  heightForLines,
  itemWidth,
  layoutFlow,
  type FlowItem,
  type FlowLayout,
} from './textFlow';

export interface TextInit {
  id: string;
  /** h is ignored unless the block is broken (then it is kept as stored). */
  bounds: Rect;
  z: number;
  updatedAt: number;
  deletedAt?: number;
  items?: readonly FlowItem[];
  /** Encoded .ink and flow the items were read from (seed the encode/hash caches; kept verbatim when broken). */
  encodedInk?: Uint8Array;
  encodedFlow?: Uint8Array;
  /** The content could not be read: read-only, serializes the original bytes. */
  broken?: string;
}

/** Ruled lines. */
export const RULE_COLOR = '#c9d6ea';
/** Below this many screen px per line the words are drawn as bars. */
export const TEXT_LOD_PX = 6;
const BAR_COLOR = '#9aa3b2';

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export class TextObject implements PageObject {
  readonly kind = 'text' as const;
  readonly id: string;
  z: number;
  readonly broken: string | undefined;
  readonly outlines = new OutlineCache();
  private x: number;
  private y: number;
  private w: number;
  private readonly storedH: number;
  private _updatedAt: number;
  private _deletedAt: number | undefined;
  private _items: readonly FlowItem[];
  private encodedInk: Uint8Array | null;
  private encodedFlow: Uint8Array | null;
  private hash: string | null = null;
  private _revision = 0;
  private cache: { items: readonly FlowItem[]; w: number; layout: FlowLayout; bounds: Rect } | null = null;

  constructor(
    init: TextInit,
    private readonly clock: () => number = Date.now,
    private readonly measure: (text: string) => number = approxTextWidth,
  ) {
    this.id = init.id;
    this.x = init.bounds.x;
    this.y = init.bounds.y;
    this.w = init.bounds.w;
    this.storedH = init.bounds.h;
    this.z = init.z;
    this._updatedAt = init.updatedAt;
    this._deletedAt = init.deletedAt;
    this._items = init.items ?? [];
    this.encodedInk = init.encodedInk ?? null;
    this.encodedFlow = init.encodedFlow ?? null;
    this.broken = init.broken;
  }

  get items(): readonly FlowItem[] {
    return this._items;
  }

  get updatedAt(): number {
    return this._updatedAt;
  }

  get deletedAt(): number | undefined {
    return this._deletedAt;
  }

  get deleted(): boolean {
    return this._deletedAt !== undefined;
  }

  get revision(): number {
    return this._revision;
  }

  /** Widths of `items` (default: the current ones), page units. */
  widthsOf(items: readonly FlowItem[] = this._items): number[] {
    return items.map((it) => itemWidth(it, this.measure));
  }

  /** Layout of `items` (default: the current ones) in a block of width `w`. */
  layoutFor(w: number, items: readonly FlowItem[] = this._items): FlowLayout {
    return layoutFlow(this.widthsOf(items), w);
  }

  /** Height the block would have with width `w` and `items`. */
  heightFor(w: number, items: readonly FlowItem[] = this._items): number {
    return this.broken ? this.storedH : heightForLines(this.layoutFor(w, items).lines);
  }

  private state(): { layout: FlowLayout; bounds: Rect } {
    const c = this.cache;
    if (c && c.items === this._items && c.w === this.w) return c;
    const layout = this.layoutFor(this.w);
    const h = this.broken ? this.storedH : heightForLines(layout.lines);
    this.cache = { items: this._items, w: this.w, layout, bounds: { x: this.x, y: this.y, w: this.w, h } };
    return this.cache;
  }

  /** In page coordinates; the height follows the content. Change it with setBounds() / setItems(). */
  get bounds(): Rect {
    return this.state().bounds;
  }

  get layout(): FlowLayout {
    return this.state().layout;
  }

  /** Number of strokes of all words (diagnostics). */
  get strokeCount(): number {
    let n = 0;
    for (const it of this._items) if (it.type === 'ink') n += it.strokes.length;
    return n;
  }

  /** Replaces the flow (word inserted, undo/redo). */
  setItems(items: readonly FlowItem[]): void {
    if (this.broken) throw new Error(`text ${this.id} is read-only: ${this.broken}`);
    this._items = items.slice();
    this._updatedAt = this.clock();
    this.encodedInk = null;
    this.encodedFlow = null;
    this.hash = null;
    this._revision++;
    this.outlines.retain(flowStrokes(this._items));
  }

  /** Moves the block and sets its width; `r.h` is ignored (the height follows the content). */
  setBounds(r: Rect): void {
    this.x = r.x;
    this.y = r.y;
    this.w = r.w;
    this.cache = null;
    this._updatedAt = this.clock();
  }

  markDeleted(): void {
    this._deletedAt = this.clock();
    this._updatedAt = this._deletedAt;
  }

  restore(): void {
    this._deletedAt = undefined;
    this._updatedAt = this.clock();
  }

  /** .ink of the strokes of all words, in flow order, glyph coordinates. */
  encode(): Uint8Array {
    if (!this.encodedInk) this.encodedInk = encodeInk(flowStrokes(this._items));
    return this.encodedInk;
  }

  encodeFlow(): Uint8Array {
    if (!this.encodedFlow) this.encodedFlow = encodeFlow(this._items);
    return this.encodedFlow;
  }

  /** FNV-1a 64 of the .ink bytes followed by the flow bytes: changes with any flow edit and only with it. */
  get contentHash(): string {
    if (this.hash === null) this.hash = fnv1a64(concat(this.encode(), this.encodeFlow()));
    return this.hash;
  }

  record(): ObjectRecord {
    const r: ObjectRecord = {
      id: this.id,
      kind: this.kind,
      bounds: { ...this.bounds },
      z: this.z,
      updatedAt: this._updatedAt,
      contentHash: this.contentHash,
      inkRef: inkRefFor(this.id),
      flowRef: flowRefFor(this.id),
    };
    if (this._deletedAt !== undefined) r.deletedAt = this._deletedAt;
    return r;
  }

  serialize(): SerializedObject {
    return { record: this.record(), ink: this.encode(), flow: this.encodeFlow() };
  }

  hitTest(point: Vec): boolean {
    return !this.deleted && rectContains(this.bounds, point);
  }

  indexFragments(): IndexFragment[] {
    return []; // index — step 6; typed words (step 3.4) will contribute here
  }

  /**
   * Visits the words with their position: left edge and baseline in PAGE coordinates
   * for a block placed at `rect` (default: its bounds; a different width re-lays it out).
   */
  forEachWord(f: (it: FlowItem, x: number, baseline: number) => void, rect: Rect = this.bounds): void {
    const layout = rect.w === this.w ? this.layout : this.layoutFor(rect.w);
    this._items.forEach((it, i) => {
      const p = layout.placed[i]!;
      f(it, rect.x + p.x, rect.y + baselineY(p.line));
    });
  }

  render(ctx: CanvasRenderingContext2D, lod: RenderLod): number {
    return this.renderAt(ctx, lod.cam, lod.clip, this.bounds);
  }

  /**
   * Draws the block as if it were at `rect` (a block being resized is drawn
   * re-laid-out for the new width). Returns the number of strokes drawn.
   */
  renderAt(ctx: CanvasRenderingContext2D, cam: Camera, clip: Rect, rect: Rect): number {
    const h = rect.w === this.w ? this.bounds.h : this.heightFor(rect.w);
    const box = { x: rect.x, y: rect.y, w: rect.w, h };
    const r = rectToScreen(cam, box);
    const s = cam.scale;
    // Words may run past the right edge (a long word is never split).
    const vis = intersectRect({ ...r, w: Math.max(r.w, clip.x + clip.w - r.x) }, clip);
    if (vis.w <= 0 || vis.h <= 0) return 0;
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    const linePx = LINE_HEIGHT * s;
    const lines = Math.round(h / LINE_HEIGHT);
    if (linePx >= 4) {
      ctx.strokeStyle = RULE_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < lines; i++) {
        const y = Math.round(r.y + (i * LINE_HEIGHT + BASELINE) * s) + 0.5;
        if (y < vis.y - 1 || y > vis.y + vis.h + 1) continue;
        ctx.moveTo(r.x, y);
        ctx.lineTo(r.x + r.w, y);
      }
      ctx.stroke();
    }
    let drawn = 0;
    const bars = linePx < TEXT_LOD_PX;
    if (bars) ctx.fillStyle = BAR_COLOR;
    this.forEachWord((it, x, base) => {
      const sx = (x * s) + cam.x;
      const sy = (base * s) + cam.y;
      const w = itemWidth(it, this.measure) * s;
      // Cull by the word's line.
      if (sx > vis.x + vis.w || sx + w < vis.x || sy - BASELINE * s > vis.y + vis.h || sy + (LINE_HEIGHT - BASELINE) * s < vis.y) return;
      if (bars) {
        ctx.fillRect(sx, sy - X_HEIGHT * s, Math.max(1, w), Math.max(1, X_HEIGHT * s));
        return;
      }
      if (it.type === 'text') {
        ctx.fillStyle = '#1d1d1f';
        ctx.font = `${TEXT_FONT_SIZE * s}px sans-serif`;
        ctx.fillText(it.text, sx, sy);
        return;
      }
      const gc = { x: sx, y: sy, scale: s };
      for (const st of it.strokes) {
        drawStroke(ctx, st, gc, this.outlines.get(st));
        drawn++;
      }
    }, box);
    ctx.strokeStyle = this.broken ? '#d62d2d' : FRAME_COLOR;
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    return drawn;
  }

  /** All strokes of the words (diagnostics, the "Проверить сохранение" check). */
  allStrokes(): Stroke[] {
    return flowStrokes(this._items);
  }
}
