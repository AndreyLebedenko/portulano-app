// Canvas block: free drawing with deep zoom (Р-6.3). Implements PageObject.
// Strokes are in LOCAL coordinates of the block. The stroke list is replaced (not
// mutated) on every edit, so a preview being built in slices keeps a consistent
// snapshot of the list it started with.

import { encodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import { IDENTITY, composeCanvas, rectContains, type Rect, type Vec } from '../view/camera';
import { OutlineCache, drawStrokesCulled, intersectRect, rectToScreen } from '../app/render';
import { fnv1a64 } from './hash';
import { inkRefFor, type IndexFragment, type ObjectRecord, type PageObject, type RenderLod, type SerializedObject } from './pageObject';

export interface CanvasInit {
  id: string;
  bounds: Rect;
  z: number;
  updatedAt: number;
  deletedAt?: number;
  strokes?: readonly Stroke[];
  /**
   * Encoded content the strokes were decoded from. Seeds the encode/hash cache so
   * loading does not re-encode. If `broken` is set, these bytes could not be decoded
   * and are kept verbatim.
   */
  encoded?: Uint8Array;
  /** Decoding error: the object is read-only and serializes its original bytes. */
  broken?: string;
}

export const CANVAS_BG = '#ffffff';
export const PLACEHOLDER_BG = '#f3f5f8';
export const FRAME_COLOR = '#b7bfcc';

export class CanvasObject implements PageObject {
  readonly kind = 'canvas' as const;
  readonly id: string;
  private _bounds: Rect;
  z: number;
  readonly broken: string | undefined;
  private _updatedAt: number;
  private _deletedAt: number | undefined;
  private _strokes: readonly Stroke[];
  private encoded: Uint8Array | null;
  private hash: string | null = null;
  /** Bumped on every content edit; cheap change detection for caches. */
  private _revision = 0;
  readonly outlines = new OutlineCache();

  constructor(
    init: CanvasInit,
    private readonly clock: () => number = Date.now,
  ) {
    this.id = init.id;
    this._bounds = { ...init.bounds };
    this.z = init.z;
    this._updatedAt = init.updatedAt;
    this._deletedAt = init.deletedAt;
    this._strokes = init.strokes ?? [];
    this.encoded = init.encoded ?? null;
    this.broken = init.broken;
  }

  /** In page coordinates. Treat as read-only: change it with setBounds(). */
  get bounds(): Rect {
    return this._bounds;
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

  get strokes(): readonly Stroke[] {
    return this._strokes;
  }

  get revision(): number {
    return this._revision;
  }

  private edited(): void {
    if (this.broken) throw new Error(`canvas ${this.id} is read-only: ${this.broken}`);
    this._updatedAt = this.clock();
    this.encoded = null;
    this.hash = null;
    this._revision++;
  }

  addStroke(s: Stroke): void {
    this.edited();
    this._strokes = [...this._strokes, s];
  }

  /** Replaces the stroke list (eraser, clear). */
  setStrokes(strokes: readonly Stroke[]): void {
    this.edited();
    this._strokes = strokes.slice();
    this.outlines.retain(this._strokes);
  }

  /**
   * Moves/resizes the block (manifest only; the content is not touched, so
   * contentHash stays). Allowed for a read-only block too: its bytes are kept.
   */
  setBounds(r: Rect): void {
    this._bounds = { ...r };
    this._updatedAt = this.clock();
  }

  markDeleted(): void {
    this._deletedAt = this.clock();
    this._updatedAt = this._deletedAt;
  }

  /** Undoes markDeleted (undo of a block deletion). */
  restore(): void {
    this._deletedAt = undefined;
    this._updatedAt = this.clock();
  }

  /** Encoded .ink of the current strokes (cached until the next edit). */
  encode(): Uint8Array {
    if (!this.encoded) this.encoded = encodeInk(this._strokes);
    return this.encoded;
  }

  get contentHash(): string {
    if (this.hash === null) this.hash = fnv1a64(this.encode());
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
    };
    if (this._deletedAt !== undefined) r.deletedAt = this._deletedAt;
    return r;
  }

  serialize(): SerializedObject {
    return { record: this.record(), ink: this.encode() };
  }

  hitTest(point: Vec): boolean {
    return !this.deleted && rectContains(this.bounds, point);
  }

  indexFragments(): IndexFragment[] {
    return []; // index — step 6
  }

  render(ctx: CanvasRenderingContext2D, lod: RenderLod): number {
    const r = rectToScreen(lod.cam, this.bounds);
    const vis = intersectRect(r, lod.clip);
    if (vis.w <= 0 || vis.h <= 0) return 0;
    let drawn = 0;
    const mode = lod.mode === 'preview' && !lod.preview ? 'placeholder' : lod.mode;
    if (mode === 'placeholder') {
      ctx.fillStyle = this._strokes.length > 0 ? PLACEHOLDER_BG : CANVAS_BG;
      ctx.fillRect(r.x, r.y, r.w, r.h);
    } else if (mode === 'preview') {
      ctx.drawImage(lod.preview!, r.x, r.y, r.w, r.h);
    } else {
      ctx.fillStyle = CANVAS_BG;
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      const cam = composeCanvas(lod.cam, this.bounds, lod.inner ?? IDENTITY);
      drawn = drawStrokesCulled(ctx, this._strokes, cam, vis, (s) => this.outlines.get(s));
      ctx.restore();
    }
    ctx.strokeStyle = this.broken ? '#d62d2d' : FRAME_COLOR;
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    return drawn;
  }
}
