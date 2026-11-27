// One frame of the page outside the active-stroke layer: background, grid, page
// bounds, objects with their LOD (vector / preview / placeholder), annotations and
// the focus layer (focusView.ts for a canvas, textFocusView.ts for a text block).
// Fully in canvas focus the page is not drawn, only the focus layer; in text focus
// the page stays, dimmed around the block. Preview requests for visible and nearby
// canvas blocks are issued here; text blocks are always drawn from vectors.

import { CANVAS_BG, FRAME_COLOR } from '../model/canvasObject';
import { drawFocusLayer, focusGeometry } from './focusView';
import { drawTextFocusLayer } from './textFocusView';
import type { Insets } from '../view/layout';
import type { Block, Page } from '../model/page';
import type { RenderLod } from '../model/pageObject';
import { PAGE_SCALE, fitRect, toScreen, toWorld, visibleWorld, type Camera, type Rect } from '../view/camera';
import { unionRects } from '../model/growth';
import { chooseLod, maxDensity, rectDistance } from './previewPlan';
import type { PreviewManager } from './previews';
import { rectToScreen } from './render';
import type { DragOverride } from './selectTool';

/** Blocks within this many viewport sizes around the viewport get previews ahead of time. */
const PREFETCH_MARGIN = 0.5;

export interface PageFrame {
  page: Page;
  pageCam: Camera;
  W: number;
  H: number;
  dpr: number;
  /** Focused block (also during the exit animation), drawn as vectors with `inner`. */
  vectorObj: Block | null;
  inner: Camera;
  /**
   * Opacity of the focus layer of `vectorObj` (0 on the page, 1 in focus, between
   * during the enter/exit animations). At 1 the page around is not drawn.
   */
  mix: number;
  /** Top and bottom bars: the focus layer covers the screen between them. */
  bars: Insets;
  previews: PreviewManager;
  /** Block being moved/resized with the "Выбор" tool (the model changes at pen up). */
  drag?: DragOverride | null;
  /**
   * Content only, for the screenshot of step 9.1 (snapshot.ts): no frame around the
   * focus window; previews are only looked at (nothing is requested or collected) and
   * a block without a fresh preview is drawn from vectors, never as a placeholder.
   */
  snapshot?: boolean;
}

export interface PageFrameResult {
  /** Objects drawn as vectors this frame (their outline caches must be kept). */
  vectorDrawn: Set<Block>;
  /** Strokes drawn for the vector (focused) block. */
  focusStrokes: number;
  annotationStrokes: number;
}

export function renderPage(ctx: CanvasRenderingContext2D, f: PageFrame, keepVector: Block | null): PageFrameResult {
  const { page, pageCam, W, H } = f;
  const clip: Rect = { x: 0, y: 0, w: W, h: H };
  ctx.fillStyle = '#e9ecf1';
  ctx.fillRect(0, 0, W, H);
  const snap = f.snapshot === true;
  const fb = f.mix > 0 ? f.vectorObj : null;
  const geom = fb && focusGeometry(pageCam, fb.bounds, f.inner, W, H, f.bars);
  if (fb?.kind === 'canvas' && geom && f.mix >= 1) {
    // Fully in focus: only the canvas over the work area, the page around is not drawn.
    const n = drawFocusLayer(ctx, fb, geom, 1, !snap);
    return { vectorDrawn: new Set([fb]), focusStrokes: n, annotationStrokes: 0 };
  }
  drawGrid(ctx, pageCam, W, H);
  drawPageBounds(ctx, pageCam, page.bounds);

  const view = visibleWorld(pageCam, W, H);
  const margin = Math.max(view.w, view.h) * PREFETCH_MARGIN;
  const screenDensity = pageCam.scale * f.dpr;
  const result: PageFrameResult = { vectorDrawn: new Set(), focusStrokes: 0, annotationStrokes: 0 };
  if (!snap) f.previews.beginCollect();
  let focusLod: RenderLod | null = null;
  let dragLod: RenderLod | null = null;

  for (const obj of page.live) {
    const distance = rectDistance(obj.bounds, view);
    if (distance > margin) continue;
    const visible = distance === 0;
    if (snap && !visible) continue; // nothing is prefetched for a frame
    const lod: RenderLod = { cam: pageCam, clip, mode: 'placeholder' };
    if (obj === f.vectorObj) {
      lod.mode = 'vector';
      lod.inner = f.inner;
    } else if (obj.kind === 'text' || obj.strokes.length === 0) {
      lod.mode = 'vector'; // nothing to draw but the background
    } else if (snap) {
      // What the screen shows when its preview is current; otherwise vectors (the frame is never worse than the screen).
      const choice = chooseLod(obj.bounds, screenDensity);
      const bitmap = f.previews.bitmap(obj);
      if (choice.kind === 'preview' && bitmap && f.previews.fresh(obj)) {
        lod.mode = 'preview';
        lod.preview = bitmap;
      } else {
        lod.mode = 'vector';
      }
    } else {
      const choice = chooseLod(obj.bounds, screenDensity);
      const bitmap = f.previews.bitmap(obj);
      if (obj === keepVector && !f.previews.fresh(obj)) {
        // Just left focus with edits: vectors (outlines are cached) until the new preview is ready.
        lod.mode = 'vector';
        if (choice.kind === 'preview') f.previews.request(obj, choice.density, distance);
      } else if (choice.kind === 'vector' && obj.outlines.size >= obj.strokes.length) {
        lod.mode = 'vector';
      } else {
        if (choice.kind === 'vector') f.previews.requestWarm(obj, distance);
        else f.previews.request(obj, choice.density, distance);
        if (bitmap) {
          lod.mode = 'preview';
          lod.preview = bitmap;
        }
        // A block zoomed past the largest preview needs at least some bitmap meanwhile.
        if (choice.kind === 'vector' && !bitmap) f.previews.request(obj, maxDensity(obj.bounds), distance);
      }
    }
    if (f.drag?.obj === obj) {
      dragLod = lod; // drawn after the other blocks, at its dragged place
      continue;
    }
    if (!visible) continue;
    if (obj === fb) {
      focusLod = lod; // drawn last, above other blocks and annotations
      continue;
    }
    const n = obj.render(ctx, lod);
    if (lod.mode === 'vector') result.vectorDrawn.add(obj);
    if (obj === f.vectorObj) result.focusStrokes = n;
  }

  if (f.drag && dragLod) {
    drawDragged(ctx, f.drag, dragLod, pageCam);
    if (dragLod.mode === 'vector') result.vectorDrawn.add(f.drag.obj);
  }

  result.annotationStrokes = page.annotations.render(ctx, pageCam, clip);

  if (fb && geom) {
    // Entering or leaving focus: the edited block is on top (overlapping blocks and
    // annotations must not cover it), the focus layer fades in/out over the page.
    if (focusLod) {
      result.focusStrokes = fb.render(ctx, focusLod);
      result.vectorDrawn.add(fb);
    }
    if (fb.kind === 'canvas') result.focusStrokes += drawFocusLayer(ctx, fb, geom, f.mix, !snap);
    else drawTextFocusLayer(ctx, geom, f.mix, !snap);
  }
  return result;
}

/**
 * A dragged block: background over the new rectangle, content shifted by the drag
 * offset (zero for a resize: the drawing stays in place on the page) and clipped to it.
 */
function drawDragged(ctx: CanvasRenderingContext2D, d: DragOverride, lod: RenderLod, pageCam: Camera): void {
  if (d.obj.kind === 'text') {
    d.obj.renderAt(ctx, pageCam, lod.clip, d.rect); // re-laid-out for the dragged width
    return;
  }
  const r = rectToScreen(pageCam, d.rect);
  ctx.save();
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  const cam = { x: pageCam.x + d.offset.x * pageCam.scale, y: pageCam.y + d.offset.y * pageCam.scale, scale: pageCam.scale };
  d.obj.render(ctx, { ...lod, cam });
  ctx.restore();
  ctx.strokeStyle = FRAME_COLOR;
  ctx.lineWidth = 1;
  ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
}

function drawPageBounds(ctx: CanvasRenderingContext2D, cam: Camera, b: Rect): void {
  const r = rectToScreen(cam, b);
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = '#a9b3c4';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w), Math.round(r.h));
  ctx.restore();
}

function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera, W: number, H: number): void {
  const step = 50;
  const px = step * cam.scale;
  if (px < 12) return;
  const o = toWorld(cam, { x: 0, y: 0 });
  ctx.strokeStyle = '#dde1e8';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = Math.floor(o.x / step) * step; ; gx += step) {
    const sx = toScreen(cam, { x: gx, y: 0 }).x;
    if (sx > W) break;
    ctx.moveTo(Math.round(sx) + 0.5, 0);
    ctx.lineTo(Math.round(sx) + 0.5, H);
  }
  for (let gy = Math.floor(o.y / step) * step; ; gy += step) {
    const sy = toScreen(cam, { x: 0, y: gy }).y;
    if (sy > H) break;
    ctx.moveTo(0, Math.round(sy) + 0.5);
    ctx.lineTo(W, Math.round(sy) + 0.5);
  }
  ctx.stroke();
}


/** Page camera showing all content (or the page bounds when empty), 90 % of the viewport. */
export function overviewCamera(page: Page, W: number, H: number): Camera {
  const r = unionRects(page.contentRects()) ?? page.bounds;
  return fitRect(r, W, H, 0.9, PAGE_SCALE);
}
