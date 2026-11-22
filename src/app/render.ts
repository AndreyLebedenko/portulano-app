// Canvas 2D rendering of strokes.
// Outlines are computed in LOCAL float64 coordinates and transformed to screen in
// JS (float64), so deep zoom does not hit float32 limits of the canvas.
// Outline caches are owned by the objects (CanvasObject, AnnotationLayer) so they
// can be released: a global cache for a 60 000-stroke page would not fit in iPad memory.

import { strokeOutline } from '../ink/geometry';
import { bboxIntersects, colorToCss, strokeBBox, type BBox, type InkPoint, type Stroke } from '../ink/stroke';
import { toScreen, toWorld, type Camera, type Rect } from '../view/camera';

const bboxes = new WeakMap<Stroke, BBox>();

/** Cached bbox of a stroke (strokes are never mutated after they are finished). */
export function strokeBounds(s: Stroke): BBox {
  let b = bboxes.get(s);
  if (!b) {
    b = strokeBBox(s);
    bboxes.set(s, b);
  }
  return b;
}

/** Outline polygon of a finished stroke, local coordinates. Not cached. */
export function outlineOf(s: Stroke): Float64Array {
  return strokeOutline({ points: s.points, width: s.width, complete: true });
}

export function fillOutline(ctx: CanvasRenderingContext2D, outline: Float64Array, cam: Camera, color: string): void {
  const n = outline.length / 2;
  if (n < 2) return;
  ctx.beginPath();
  ctx.moveTo(outline[0]! * cam.scale + cam.x, outline[1]! * cam.scale + cam.y);
  for (let i = 1; i < n; i++) ctx.lineTo(outline[i * 2]! * cam.scale + cam.x, outline[i * 2 + 1]! * cam.scale + cam.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** Draw a finished stroke with a local → screen camera; `outline` defaults to computing it. */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, cam: Camera, outline: Float64Array = outlineOf(s)): void {
  fillOutline(ctx, outline, cam, colorToCss(s.color));
}

/** Draw a finished stroke clipped to the screen rectangle `clip` (identity transform × dpr). */
export function drawStrokeClipped(ctx: CanvasRenderingContext2D, dpr: number, clip: Rect, s: Stroke, cam: Camera, outline: Float64Array): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.w, clip.h);
  ctx.clip();
  drawStroke(ctx, s, cam, outline);
  ctx.restore();
}

/** Draw an in-progress stroke whose points are in SCREEN coordinates. */
export function drawLiveStroke(
  ctx: CanvasRenderingContext2D,
  screenPoints: readonly InkPoint[],
  widthPx: number,
  color: number,
  simulatePressure: boolean,
): void {
  const outline = strokeOutline({ points: screenPoints, width: widthPx, complete: false, simulatePressure });
  fillOutline(ctx, outline, { x: 0, y: 0, scale: 1 }, colorToCss(color));
}

/** Local rectangle visible through `cam` inside the screen rectangle `clip`. */
export function visibleLocal(cam: Camera, clip: Rect): BBox {
  const a = toWorld(cam, { x: clip.x, y: clip.y });
  const b = toWorld(cam, { x: clip.x + clip.w, y: clip.y + clip.h });
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

/**
 * Draw strokes with a local → screen camera `cam`, culled to the screen rectangle
 * `clip` by bbox. `outline` supplies (usually cached) outlines. Returns strokes drawn.
 */
export function drawStrokesCulled(
  ctx: CanvasRenderingContext2D,
  strokes: readonly Stroke[],
  cam: Camera,
  clip: Rect,
  outline: (s: Stroke) => Float64Array,
): number {
  const visible = visibleLocal(cam, clip);
  let drawn = 0;
  for (const s of strokes) {
    if (!bboxIntersects(strokeBounds(s), visible)) continue;
    drawStroke(ctx, s, cam, outline(s));
    drawn++;
  }
  return drawn;
}

/** Screen rectangle of a page rectangle. */
export function rectToScreen(page: Camera, r: Rect): Rect {
  const p = toScreen(page, { x: r.x, y: r.y });
  return { x: p.x, y: p.y, w: r.w * page.scale, h: r.h * page.scale };
}

/** Intersection of two rectangles (w/h may be ≤ 0 when they do not overlap). */
export function intersectRect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}

/**
 * Outline cache owned by one object. Can be warmed in time slices (so switching
 * a big block to vector rendering never computes 2000 outlines in one frame) and
 * released when the object goes back to its raster preview.
 */
export class OutlineCache {
  private readonly map = new Map<Stroke, Float64Array>();

  get size(): number {
    return this.map.size;
  }

  get(s: Stroke): Float64Array {
    let o = this.map.get(s);
    if (!o) {
      o = outlineOf(s);
      this.map.set(s, o);
    }
    return o;
  }

  has(s: Stroke): boolean {
    return this.map.has(s);
  }

  /** Stores a known outline (e.g. a translated copy of a moved stroke's outline). */
  put(s: Stroke, outline: Float64Array): void {
    this.map.set(s, outline);
  }

  /** Cached outline or undefined (no computation). */
  peek(s: Stroke): Float64Array | undefined {
    return this.map.get(s);
  }

  /** Computes missing outlines until `deadline` (clock `now`); true when all are cached. */
  warm(strokes: readonly Stroke[], deadline: number, now: () => number): boolean {
    let n = 0;
    for (const s of strokes) {
      if (this.map.has(s)) continue;
      if (n > 0 && (n & 7) === 0 && now() >= deadline) return false;
      this.get(s);
      n++;
    }
    return true;
  }

  /** Keeps only outlines of `strokes` (after strokes were removed). */
  retain(strokes: readonly Stroke[]): void {
    if (this.map.size === 0) return;
    const keep = new Set(strokes);
    for (const s of this.map.keys()) if (!keep.has(s)) this.map.delete(s);
  }

  clear(): void {
    this.map.clear();
  }
}
