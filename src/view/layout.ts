// Screen layout around the panels: framing a block in focus and placing floating
// panels so that they never go under the (measured) top and bottom bars or off
// the screen. Pure.

import { fitRect, type Camera, type Rect, type ScaleLimits } from './camera';

/** Screen strips taken by fixed UI at the top and bottom, px. */
export interface Insets {
  top: number;
  bottom: number;
}

/** Page camera that fits `rect` into the screen between the insets, filling `fill` of that area. */
export function focusFrame(rect: Rect, W: number, H: number, insets: Insets, fill: number, lim: ScaleLimits): Camera {
  const free = Math.max(1, H - insets.top - insets.bottom);
  const cam = fitRect(rect, W, free, fill, lim);
  return { ...cam, y: cam.y + insets.top };
}

/** Work area of focus mode: the whole screen between the top and bottom bars. */
export function workArea(W: number, H: number, insets: Insets): Rect {
  return { x: 0, y: insets.top, w: W, h: Math.max(0, H - insets.top - insets.bottom) };
}

/** Distance between a floating panel and its target, px. */
export const PANEL_GAP = 10;
/** Distance between a floating panel and the left/right screen edge, px. */
export const PANEL_MARGIN = 8;

/**
 * Position (left, top) of a floating panel of size `w` × `h` next to the screen
 * rectangle `target`: above it; below it when there is no room above; otherwise at
 * the top of the free area. Always clamped into the visible area between the
 * insets (when the panel is taller than that area, its top stays below the top inset).
 */
export function placePanel(target: Rect, w: number, h: number, W: number, H: number, insets: Insets): { left: number; top: number } {
  const minTop = insets.top;
  const maxTop = H - insets.bottom - h;
  let top = target.y - h - PANEL_GAP;
  if (top < minTop) top = target.y + target.h + PANEL_GAP;
  if (top > maxTop) top = minTop;
  top = Math.max(minTop, Math.min(top, maxTop));
  const left = Math.max(PANEL_MARGIN, Math.min(target.x + target.w / 2 - w / 2, W - w - PANEL_MARGIN));
  return { left, top };
}
