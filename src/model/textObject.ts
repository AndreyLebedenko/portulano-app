// Rich-text block (Р-6.3, М-11): a flow of words on ruled lines. Implements
// PageObject. The height is not free: it is the number of laid-out lines × the
// line height (at least one line); the user changes only x, y and the width.
// Content = the flow (flowFormat.ts) + the strokes of its InkGlyphs (one .ink in
// glyph coordinates). The item list is replaced, never mutated, on every edit.
//
// A typed word that is still being typed (step 3.5) is a DRAFT: state of the focus,
// not content. The block lays out and draws "items + draft" (displayItems, layout,
// bounds), while items, the saved record, the encoded files, the hash and the index
// fragments know only the committed items.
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
  type MeasureText,
  typedFont,
  typedWord,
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

/**
 * A typed word being typed: `insert` - a new word before items[index]; `replace` - it will
 * replace items[index] when it is finished (shown in its place once it has letters);
 * `reopen` - items[index] is a typed word being edited (shown in place of it, and gone while empty).
 */
export interface Draft {
  readonly kind: 'insert' | 'replace' | 'reopen';
  readonly index: number;
  readonly text: string;
}

/** The flow as it is drawn: `items` with the draft in it. */
export function withDraft(items: readonly FlowItem[], d: Draft | null): readonly FlowItem[] {
  if (!d) return items;
  const i = Math.max(0, Math.min(d.index, items.length));
  const word = typedWord(d.text);
  if (d.kind === 'insert' || i >= items.length) return d.text === '' ? items : [...items.slice(0, i), word, ...items.slice(i)];
  if (d.text === '') return d.kind === 'reopen' ? [...items.slice(0, i), ...items.slice(i + 1)] : items;
  return [...items.slice(0, i), word, ...items.slice(i + 1)];
}

/** Ruled lines. */
export const RULE_COLOR = '#c9d6ea';
/** Below this many screen px per line the words are drawn as bars. */
export const TEXT_LOD_PX = 6;
const BAR_COLOR = '#9aa3b2';
export const TYPED_COLOR = '#1d1d1f';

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
  private _draft: Draft | null = null;
  private shown: { items: readonly FlowItem[]; draft: Draft | null; out: readonly FlowItem[] } | null = null;
  private cache: { items: readonly FlowItem[]; w: number; layout: FlowLayout; bounds: Rect } | null = null;

  constructor(
    init: TextInit,
    private readonly clock: () => number = Date.now,
    private readonly measure: MeasureText = approxTextWidth,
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

  /** The typed word being typed, or null (step 3.5). */
  get draft(): Draft | null {
    return this._draft;
  }

  /** Sets (or, with null, drops) the draft: the block is laid out and drawn with it, nothing else changes. */
  setDraft(d: Draft | null): void {
    if (this.broken) return;
    this._draft = d;
  }

  /** What is drawn: the flow with the draft in it (the very items while there is no draft). */
  get displayItems(): readonly FlowItem[] {
    const c = this.shown;
    if (c && c.items === this._items && c.draft === this._draft) return c.out;
    const out = withDraft(this._items, this._draft);
    this.shown = { items: this._items, draft: this._draft, out };
    return out;
  }

  /** Widths of `items` (default: the ones drawn, draft included), page units. */
  widthsOf(items: readonly FlowItem[] = this.displayItems): number[] {
    return items.map((it) => itemWidth(it, this.measure));
  }

  /** Width of one word (typed words by the injected measure), page units. */
  widthOf(it: FlowItem): number {
    return itemWidth(it, this.measure);
  }

  /** Layout of `items` (default: the ones drawn) in a block of width `w`. */
  layoutFor(w: number, items: readonly FlowItem[] = this.displayItems): FlowLayout {
    return layoutFlow(this.widthsOf(items), w);
  }

  /** Height the block would have with width `w` and `items` (default: the ones drawn). */
  heightFor(w: number, items: readonly FlowItem[] = this.displayItems): number {
    return this.broken ? this.storedH : heightForLines(this.layoutFor(w, items).lines);
  }

  private state(): { layout: FlowLayout; bounds: Rect } {
    const c = this.cache;
    const items = this.displayItems;
    if (c && c.items === items && c.w === this.w) return c;
    const layout = this.layoutFor(this.w, items);
    const h = this.broken ? this.storedH : heightForLines(layout.lines);
    this.cache = { items, w: this.w, layout, bounds: { x: this.x, y: this.y, w: this.w, h } };
    return this.cache;
  }

  /** In page coordinates; the height follows the content (the draft included). Change it with setBounds() / setItems(). */
  get bounds(): Rect {
    return this.state().bounds;
  }

  /** The bounds of the committed items only (what is saved and what the page ceiling is checked against). */
  get committedBounds(): Rect {
    return { x: this.x, y: this.y, w: this.w, h: this.heightFor(this.w, this._items) };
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

  /** Replaces the flow (word inserted, undo/redo); the indexes of a draft would be stale, so it goes. */
  setItems(items: readonly FlowItem[]): void {
    if (this.broken) throw new Error(`text ${this.id} is read-only: ${this.broken}`);
    this._draft = null;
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
      bounds: this.committedBounds,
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

  /**
   * The typed words of the block, in flow order, separated by a space; handwritten words are
   * skipped (recognition is a later step). No typed words: no fragment. Only the fragment of
   * this object: index.json, search and recomputation are step 6.
   */
  indexFragments(): IndexFragment[] {
    const words = this._items.flatMap((it) => (it.type === 'text' ? [it.text] : []));
    return words.length === 0 ? [] : [{ objectId: this.id, text: words.join(' ') }];
  }

  /**
   * Visits the words as drawn (the draft included) with their position: left edge and
   * baseline in PAGE coordinates for a block placed at `rect` (default: its bounds; a
   * different width re-lays it out).
   */
  forEachWord(f: (it: FlowItem, x: number, baseline: number) => void, rect: Rect = this.bounds): void {
    const layout = rect.w === this.w ? this.layout : this.layoutFor(rect.w);
    this.displayItems.forEach((it, i) => {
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
      const w = this.widthOf(it) * s;
      // Cull by the word's line.
      if (sx > vis.x + vis.w || sx + w < vis.x || sy - BASELINE * s > vis.y + vis.h || sy + (LINE_HEIGHT - BASELINE) * s < vis.y) return;
      if (bars) {
        ctx.fillRect(sx, sy - X_HEIGHT * s, Math.max(1, w), Math.max(1, X_HEIGHT * s));
        return;
      }
      if (it.type === 'text') {
        // Drawn through a scale transform, so the word is as wide as the layout says at every zoom.
        ctx.save();
        ctx.translate(sx, sy);
        ctx.scale(s, s);
        ctx.fillStyle = TYPED_COLOR;
        ctx.font = typedFont(TEXT_FONT_SIZE);
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillText(it.text, 0, 0);
        ctx.restore();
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
