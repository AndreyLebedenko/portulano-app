// Focus mode over the whole screen (step 2.1, Р-6.6, Р-6.7): the content of the
// focused canvas is drawn on the whole work area (between the top and bottom bars)
// through the canvas camera, not cut by the block window. The window is the local
// rectangle 0…w × 0…h of the block (what the page and the preview show) seen through
// the canvas camera, so it follows pinch and pan: plain canvas background inside,
// light dimming outside, a thin frame on its edge. The page around is not drawn in
// focus. Pen, eraser and lasso work on the whole work area; points outside the
// window get local coordinates outside the bounds.

import { t as words } from '../i18n';
import type { Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import { CANVAS_BG, type CanvasObject } from '../model/canvasObject';
import { composeCanvas, rectContains, type Camera, type Rect } from '../view/camera';
import { workArea, type Insets } from '../view/layout';
import { CONSUMED, EraseGesture, InkGesture, type PenGesture, type PenHost } from './penTools';
import { drawStrokeClipped, drawStrokesCulled, intersectRect, rectToScreen } from './render';
import type { ToolState } from './toolbars';

/** Dimming of the canvas outside the block window (fully in focus). */
export const FOCUS_DIM_RGB = '30, 35, 45';
export const FOCUS_DIM_ALPHA = 0.22;
/** Frame on the edge of the block window. */
export const FOCUS_FRAME_COLOR = '#2f7df6';
export const FOCUS_FRAME_WIDTH = 1.5;

/** Where things are on the screen in focus. */
export interface FocusGeometry {
  /** Work area: the whole screen between the bars. */
  work: Rect;
  /** Block window: the local rectangle 0…w × 0…h of the block on the screen (at inner ×1: the bounds on the page). */
  window: Rect;
  /** local → screen camera of the canvas. */
  cam: Camera;
}

export function focusGeometry(pageCam: Camera, bounds: Rect, inner: Camera, W: number, H: number, insets: Insets): FocusGeometry {
  const cam = composeCanvas(pageCam, bounds, inner);
  return { work: workArea(W, H, insets), window: rectToScreen(cam, { x: 0, y: 0, w: bounds.w, h: bounds.h }), cam };
}

/** Pen-down in focus: anywhere in the work area (also outside the block window). */
export function acceptsPen(g: FocusGeometry, p: { x: number; y: number }): boolean {
  return rectContains(g.work, p);
}

/** What a pen-down in focus needs from the lasso (LassoTool). */
export interface LassoStarter {
  down(p: InputPoint, obj: CanvasObject, cam: Camera): PenGesture;
}

/**
 * Gesture of a pen-down in the focused block `b`: null outside the work area (the
 * pen is ignored); a read-only block refuses with a toast.
 */
export function focusPenGesture(
  host: PenHost,
  lasso: LassoStarter,
  tools: Pick<ToolState, 'focusTool' | 'focusColor' | 'focusWidth'>,
  b: CanvasObject,
  g: FocusGeometry,
  points: InputPoint[],
): PenGesture | null {
  const first = points[0];
  if (!first || !acceptsPen(g, first)) return null;
  if (b.broken) {
    host.toast(words.refuse.blockReadOnly);
    return CONSUMED;
  }
  if (tools.focusTool === 'lasso') return lasso.down(first, b, g.cam);
  if (tools.focusTool === 'eraser') return new EraseGesture(host, b, g.cam, points);
  return new InkGesture(host, b, g.cam, { color: tools.focusColor, widthPx: tools.focusWidth }, points);
}

/**
 * The focus layer of `b`: canvas background and strokes over the work area, dimming
 * outside the window, the window frame. `mix` (0…1) is its opacity during the enter
 * and exit animations, drawn over the page (where the page shows the same block as
 * vectors with the same camera, so the block itself does not flicker). `frame` false:
 * no frame on the window edge (the screenshot of step 9.1 is content only). Returns strokes drawn.
 */
export function drawFocusLayer(ctx: CanvasRenderingContext2D, b: CanvasObject, g: FocusGeometry, mix: number, frame = true): number {
  if (mix <= 0) return 0;
  const { work: w, window: r } = g;
  ctx.save();
  ctx.beginPath();
  ctx.rect(w.x, w.y, w.w, w.h);
  ctx.clip();
  ctx.globalAlpha = mix;
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(w.x, w.y, w.w, w.h);
  const drawn = drawStrokesCulled(ctx, b.strokes, g.cam, w, (s) => b.outlines.get(s));
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.rect(w.x, w.y, w.w, w.h);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = `rgba(${FOCUS_DIM_RGB}, ${FOCUS_DIM_ALPHA * mix})`;
  ctx.fill('evenodd');
  if (frame) {
    ctx.globalAlpha = mix;
    ctx.strokeStyle = FOCUS_FRAME_COLOR;
    ctx.lineWidth = FOCUS_FRAME_WIDTH;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }
  ctx.restore();
  return drawn;
}

/** Screen bounding box of a stroke outline (local coordinates) under `cam`. */
function outlineScreenBox(outline: Float64Array, cam: Camera): Rect | null {
  if (outline.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < outline.length; i += 2) {
    const x = outline[i]!;
    const y = outline[i + 1]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { x: minX * cam.scale + cam.x, y: minY * cam.scale + cam.y, w: (maxX - minX) * cam.scale, h: (maxY - minY) * cam.scale };
}

/**
 * Draws a just-finished stroke straight onto the main layer when it lies wholly
 * inside the block window (no dimming to apply). False: the caller redraws the frame.
 */
export function drawFinishedInWindow(ctx: CanvasRenderingContext2D, dpr: number, g: FocusGeometry, s: Stroke, cam: Camera, outline: Float64Array): boolean {
  const box = outlineScreenBox(outline, cam);
  const r = g.window;
  if (!box || box.x < r.x || box.y < r.y || box.x + box.w > r.x + r.w || box.y + box.h > r.y + r.h) return false;
  drawStrokeClipped(ctx, dpr, intersectRect(r, g.work), s, cam, outline);
  return true;
}
