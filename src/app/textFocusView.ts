// Drawing of text focus (Р-6.6, Р-5.4): the page stays visible around the block,
// dimmed, with the block framed; the handwriting input zone at the bottom with its
// guides and the strokes of the pass being written (a space dash is drawn faint).

import type { Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';
import { ZONE_BASELINE, ZONE_X_HEIGHT } from '../view/layout';
import { FOCUS_DIM_ALPHA, FOCUS_DIM_RGB, FOCUS_FRAME_COLOR, FOCUS_FRAME_WIDTH, type FocusGeometry } from './focusView';
import { drawStroke } from './render';

/** Dimming of the page around a text block in focus (the page is the context here). */
export const TEXT_DIM_ALPHA = FOCUS_DIM_ALPHA * 1.5;
const ZONE_BG = '#f4f7fb';
const ZONE_EDGE = '#c3cad6';
const GUIDE = '#9db7e0';

/** Dims the work area outside the block window and frames the window; `mix` 0…1 fades it in/out. */
export function drawTextFocusLayer(ctx: CanvasRenderingContext2D, g: FocusGeometry, mix: number): void {
  if (mix <= 0) return;
  const { work: w, window: r } = g;
  ctx.save();
  ctx.beginPath();
  ctx.rect(w.x, w.y, w.w, w.h);
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = `rgba(${FOCUS_DIM_RGB}, ${TEXT_DIM_ALPHA * mix})`;
  ctx.fill('evenodd');
  ctx.globalAlpha = mix;
  ctx.strokeStyle = FOCUS_FRAME_COLOR;
  ctx.lineWidth = FOCUS_FRAME_WIDTH;
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.restore();
}

/** Alpha of a space dash in the zone: it is not ink and will not be drawn in the line, so it is shown faint. */
export const DASH_ALPHA = 0.4;

/**
 * The input zone at `zone` (screen) with its guides and `strokes` (zone coordinates);
 * the strokes `isDash` says are space dashes are drawn faint.
 */
export function drawInputZone(ctx: CanvasRenderingContext2D, zone: Rect, strokes: readonly Stroke[], mix: number, isDash: (s: Stroke) => boolean = () => false): void {
  if (mix <= 0) return;
  ctx.save();
  ctx.globalAlpha = mix;
  ctx.fillStyle = ZONE_BG;
  ctx.fillRect(zone.x, zone.y, zone.w, zone.h);
  ctx.strokeStyle = ZONE_EDGE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(zone.x, Math.round(zone.y) + 0.5);
  ctx.lineTo(zone.x + zone.w, Math.round(zone.y) + 0.5);
  ctx.stroke();
  const base = Math.round(zone.y + ZONE_BASELINE) + 0.5;
  ctx.strokeStyle = GUIDE;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(zone.x + 16, base);
  ctx.lineTo(zone.x + zone.w - 16, base);
  ctx.stroke();
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(zone.x + 16, base - ZONE_X_HEIGHT);
  ctx.lineTo(zone.x + zone.w - 16, base - ZONE_X_HEIGHT);
  ctx.stroke();
  ctx.setLineDash([]);
  if (strokes.length === 0) {
    ctx.fillStyle = '#8a93a3';
    ctx.font = '15px -apple-system, system-ui, sans-serif';
    ctx.fillText('Пишите здесь — после паузы слова встанут на место курсора', zone.x + 20, zone.y + 28);
    ctx.fillText('Прочерк под сплошной линией — пробел, он сразу вставляет написанное', zone.x + 20, zone.y + 50);
  }
  const cam = { x: zone.x, y: zone.y, scale: 1 };
  for (const s of strokes) {
    if (!isDash(s)) {
      drawStroke(ctx, s, cam);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = mix * DASH_ALPHA;
    drawStroke(ctx, s, cam);
    ctx.restore();
  }
  ctx.restore();
}

const CURSOR_COLOR = '#2f7df6';
const SELECT_FILL = 'rgba(47, 125, 246, 0.2)';
const SELECT_EDGE = '#2f7df6';

/** The cursor: a vertical bar of the line height at screen x, from screen y `top`. */
export function drawCursor(ctx: CanvasRenderingContext2D, x: number, top: number, height: number, mix: number): void {
  if (mix <= 0) return;
  ctx.save();
  ctx.globalAlpha = mix;
  ctx.fillStyle = CURSOR_COLOR;
  const w = 2;
  ctx.fillRect(Math.round(x - w / 2), Math.round(top), w, Math.round(height));
  ctx.restore();
}

/** A selected word: a tinted fill with a thin frame over its rectangle (screen px); the layout does not change. */
export function drawWordSelection(ctx: CanvasRenderingContext2D, r: Rect, mix: number): void {
  if (mix <= 0) return;
  ctx.save();
  ctx.globalAlpha = mix;
  ctx.fillStyle = SELECT_FILL;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.strokeStyle = SELECT_EDGE;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(r.x + 0.75, r.y + 0.75, r.w - 1.5, r.h - 1.5);
  ctx.restore();
}
