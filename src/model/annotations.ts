// Annotation layer (Р-6.3, Р-5.5, М-3): quick-pen strokes on the page itself,
// in PAGE coordinates, only width and colour. Above all objects, no ports, not
// indexed. Stored as a separate .ink.

import { encodeInk } from '../ink/codec';
import type { BBox, Stroke } from '../ink/stroke';
import type { Camera, Rect } from '../view/camera';
import { OutlineCache, drawStrokesCulled, strokeBounds } from '../app/render';

export function bboxToRect(b: BBox): Rect {
  return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

/** Key of the annotation layer's .ink among a page's content entries; the target of its history steps and saving. */
export const ANNOTATIONS_KEY = 'annotations';

export class AnnotationLayer {
  /** Like a block's id: what the history, saving and the clipboard call the layer. */
  readonly id = ANNOTATIONS_KEY;
  private _strokes: readonly Stroke[];
  private bboxRect: Rect | null | undefined;
  readonly outlines = new OutlineCache();

  /** `broken`: the stored .ink could not be decoded; the layer is read-only and keeps `encoded`. */
  constructor(
    strokes: readonly Stroke[] = [],
    readonly broken?: string,
    private readonly encoded?: Uint8Array,
  ) {
    this._strokes = strokes;
  }

  get strokes(): readonly Stroke[] {
    return this._strokes;
  }

  private check(): void {
    if (this.broken) throw new Error(`annotations are read-only: ${this.broken}`);
  }

  add(s: Stroke): void {
    this.check();
    this._strokes = [...this._strokes, s];
    this.bboxRect = undefined;
  }

  setStrokes(strokes: readonly Stroke[]): void {
    this.check();
    this._strokes = strokes.slice();
    this.outlines.retain(this._strokes);
    this.bboxRect = undefined;
  }

  /** Page rectangles of the strokes (for page growth). */
  strokeRects(): Rect[] {
    return this._strokes.map((s) => bboxToRect(strokeBounds(s)));
  }

  /** Union bbox of all strokes, page coordinates; null when empty. */
  get bounds(): Rect | null {
    if (this.bboxRect === undefined) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const s of this._strokes) {
        const b = strokeBounds(s);
        minX = Math.min(minX, b.minX);
        minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX);
        maxY = Math.max(maxY, b.maxY);
      }
      this.bboxRect = minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    return this.bboxRect;
  }

  encode(): Uint8Array {
    return this.broken && this.encoded ? this.encoded : encodeInk(this._strokes);
  }

  /** Vector drawing culled to the visible screen rectangle; `cam` is page → screen. */
  render(ctx: CanvasRenderingContext2D, cam: Camera, clip: Rect): number {
    return drawStrokesCulled(ctx, this._strokes, cam, clip, (s) => this.outlines.get(s));
  }
}
