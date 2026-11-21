// Canvas 2D rendering of strokes, blocks and previews.
// Outlines are computed once per stroke in LOCAL float64 coordinates and transformed
// to screen in JS (float64), so deep zoom does not hit float32 limits of the canvas.

import { strokeOutline } from '../ink/geometry';
import { bboxIntersects, colorToCss, strokeBBox, type BBox, type InkPoint, type Stroke } from '../ink/stroke';
import { toScreen, toWorld, type Camera, type Rect } from '../view/camera';

interface StrokeCache {
  outline: Float64Array;
  bbox: BBox;
}

const cache = new WeakMap<Stroke, StrokeCache>();

function cached(s: Stroke): StrokeCache {
  let c = cache.get(s);
  if (!c) {
    c = { outline: strokeOutline({ points: s.points, width: s.width, complete: true }), bbox: strokeBBox(s) };
    cache.set(s, c);
  }
  return c;
}

export function strokeBounds(s: Stroke): BBox {
  return cached(s).bbox;
}

function fillOutline(ctx: CanvasRenderingContext2D, outline: Float64Array, cam: Camera, color: string): void {
  const n = outline.length / 2;
  if (n < 2) return;
  ctx.beginPath();
  ctx.moveTo(outline[0]! * cam.scale + cam.x, outline[1]! * cam.scale + cam.y);
  for (let i = 1; i < n; i++) ctx.lineTo(outline[i * 2]! * cam.scale + cam.x, outline[i * 2 + 1]! * cam.scale + cam.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** Draw a finished stroke with a local → screen camera. */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, cam: Camera): void {
  fillOutline(ctx, cached(s).outline, cam, colorToCss(s.color));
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

/**
 * Draw the strokes of a block whose local → screen camera is `cam`, clipped to the
 * screen rectangle `clip`. Only strokes whose bbox intersects the visible part are drawn.
 * Returns the number of strokes drawn.
 */
export function drawStrokesCulled(ctx: CanvasRenderingContext2D, strokes: readonly Stroke[], cam: Camera, clip: Rect): number {
  const a = toWorld(cam, { x: clip.x, y: clip.y });
  const b = toWorld(cam, { x: clip.x + clip.w, y: clip.y + clip.h });
  const visible: BBox = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
  let drawn = 0;
  for (const s of strokes) {
    if (!bboxIntersects(cached(s).bbox, visible)) continue;
    drawStroke(ctx, s, cam);
    drawn++;
  }
  return drawn;
}

/** Screen rectangle of a page rectangle. */
export function rectToScreen(page: Camera, r: Rect): Rect {
  const p = toScreen(page, { x: r.x, y: r.y });
  return { x: p.x, y: p.y, w: r.w * page.scale, h: r.h * page.scale };
}

/** Max side of a preview bitmap, device pixels. */
const PREVIEW_MAX_SIDE = 2048;

/**
 * Raster preview of a block at ×1 inner zoom (Р-7.3). The bitmap is `density`
 * device pixels per page unit, capped to PREVIEW_MAX_SIDE.
 */
export function renderPreview(rect: Rect, strokes: readonly Stroke[], density: number): HTMLCanvasElement {
  const d = Math.min(density, PREVIEW_MAX_SIDE / rect.w, PREVIEW_MAX_SIDE / rect.h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(rect.w * d));
  c.height = Math.max(1, Math.round(rect.h * d));
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  const cam: Camera = { x: 0, y: 0, scale: d };
  for (const s of strokes) drawStroke(ctx, s, cam);
  return c;
}
