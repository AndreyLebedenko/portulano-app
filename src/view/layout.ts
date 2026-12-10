// Screen layout around the panels: framing a block in focus, placing floating
// panels so that they never go under the (measured) top and bottom bars, the
// column at the right edge or off the screen, and placing that column. Pure.

import { clampScale, fitRect, type Camera, type Rect, type ScaleLimits } from './camera';

/** Screen strips taken by fixed UI at the top, at the bottom and at the right (the column of step 11; none when absent), px. */
export interface Insets {
  top: number;
  bottom: number;
  right?: number;
}

/** Screen width left of the column at the right edge. */
const freeWidth = (W: number, insets: Insets) => Math.max(1, W - (insets.right ?? 0));

/** Page camera that fits `rect` into the screen inside the insets, filling `fill` of that area. */
export function focusFrame(rect: Rect, W: number, H: number, insets: Insets, fill: number, lim: ScaleLimits): Camera {
  const free = Math.max(1, H - insets.top - insets.bottom);
  const cam = fitRect(rect, freeWidth(W, insets), free, fill, lim);
  return { ...cam, y: cam.y + insets.top };
}

/** Work area of focus mode: the whole screen between the top and bottom bars (the column floats over it). */
export function workArea(W: number, H: number, insets: Insets): Rect {
  return { x: 0, y: insets.top, w: W, h: Math.max(0, H - insets.top - insets.bottom) };
}

/** The part of the work area the column does not cover: where pasted content goes and the lasso keeps its handles. */
export function freeArea(W: number, H: number, insets: Insets): Rect {
  const a = workArea(W, H, insets);
  return { ...a, w: Math.max(0, a.w - (insets.right ?? 0)) };
}

/**
 * The work area as a rectangle in the LOCAL coordinates of the focused canvas, through its camera `cam`
 * (local → screen; at deep zoom a few local units): what the author sees now, where pasted strokes go.
 */
export function localArea(cam: Camera, work: Rect): Rect {
  return { x: (work.x - cam.x) / cam.scale, y: (work.y - cam.y) / cam.scale, w: work.w / cam.scale, h: work.h / cam.scale };
}

// ---------- text focus (Р-6.6, Р-5.4) ----------

/** Height of the handwriting input zone at the bottom of the work area, screen px. */
export const ZONE_H = 200;
/**
 * Guide baseline of the zone (from its top) and the x-height its guides suggest, screen px.
 * Every word is scaled by X_HEIGHT / ZONE_X_HEIGHT and put on this baseline (inkNormalize.ts),
 * so ZONE_X_HEIGHT is the natural size of the author's writing (about 20-25 px measured on
 * the iPad); below the baseline ZONE_H - ZONE_BASELINE px are left for descenders.
 */
export const ZONE_BASELINE = 140;
export const ZONE_X_HEIGHT = 25;
/** Gap between the framed text block and the top bar / the zone, px. */
export const TEXT_FOCUS_MARGIN = 16;
/** Text focus frames the block by width, filling this much of the screen width… */
export const TEXT_FOCUS_FILL = 0.92;
/** …but never magnifies more than this (a narrow block would get huge lines). */
export const TEXT_FOCUS_MAX_SCALE = 3;

/** The input zone: a full-width strip right above the bottom bar. */
export function zoneRect(W: number, H: number, insets: Insets): Rect {
  return { x: 0, y: H - insets.bottom - ZONE_H, w: W, h: ZONE_H };
}

/**
 * Insets of the free area in text focus: the zone is taken from the bottom. `zone` is the
 * height it takes now: ZONE_H, or 0 while the on-screen keyboard is open and the zone hidden
 * (step 3.5; the toolbar then sits above the keyboard, so `insets.bottom` already holds the keyboard).
 */
export function textInsets(insets: Insets, zone = ZONE_H): Insets {
  return { top: insets.top, bottom: insets.bottom + zone };
}

/** Allowed range of the block's top edge on screen: top-aligned, or scrolled up to show its end. */
function topRange(rect: Rect, scale: number, H: number, insets: Insets, zone: number): [number, number] {
  const free = textInsets(insets, zone);
  const top = free.top + TEXT_FOCUS_MARGIN;
  const bottom = H - free.bottom - TEXT_FOCUS_MARGIN;
  return [Math.min(top, bottom - rect.h * scale), top];
}

/**
 * Page camera of text focus: the block framed by WIDTH (centred, TEXT_FOCUS_FILL of
 * the screen width left of the column), its top under the top bar; a block taller than
 * the free area above the zone is shown at its end (where the next word goes).
 */
export function textFocusFrame(rect: Rect, W: number, H: number, insets: Insets, lim: ScaleLimits, zone = ZONE_H): Camera {
  const width = freeWidth(W, insets);
  const scale = clampScale(Math.min((width * TEXT_FOCUS_FILL) / Math.max(1, rect.w), TEXT_FOCUS_MAX_SCALE), lim);
  const [lo] = topRange(rect, scale, H, insets, zone);
  return { x: (width - rect.w * scale) / 2 - rect.x * scale, y: lo - rect.y * scale, scale };
}

/**
 * Vertical scroll of the block in text focus (one finger): only up and down, within
 * the range where the block is top-aligned or its end is above the zone.
 */
export function scrollText(cam: Camera, rect: Rect, dy: number, H: number, insets: Insets, zone = ZONE_H): Camera {
  const [lo, hi] = topRange(rect, cam.scale, H, insets, zone);
  const top = Math.max(lo, Math.min(hi, rect.y * cam.scale + cam.y + dy));
  return { ...cam, y: top - rect.y * cam.scale };
}

/** After the block grew: scroll up just enough that its end is above the zone (no change otherwise). */
export function revealEnd(cam: Camera, rect: Rect, H: number, insets: Insets, zone = ZONE_H): Camera {
  const bottom = H - textInsets(insets, zone).bottom - TEXT_FOCUS_MARGIN;
  const over = (rect.y + rect.h) * cam.scale + cam.y - bottom;
  return over > 0 ? { ...cam, y: cam.y - over } : cam;
}

/** Distance between a floating panel and its target, px. */
export const PANEL_GAP = 10;
/** Distance between a floating panel and the left/right screen edge, px. */
export const PANEL_MARGIN = 8;

/**
 * Position (left, top) of a floating panel of size `w` × `h` next to the screen
 * rectangle `target`: above it; below it when there is no room above; otherwise at
 * the top of the free area. Always clamped into the visible area inside the
 * insets (when the panel is taller than that area, its top stays below the top inset).
 */
export function placePanel(target: Rect, w: number, h: number, W: number, H: number, insets: Insets): { left: number; top: number } {
  const minTop = insets.top;
  const maxTop = H - insets.bottom - h;
  let top = target.y - h - PANEL_GAP;
  if (top < minTop) top = target.y + target.h + PANEL_GAP;
  if (top > maxTop) top = minTop;
  top = Math.max(minTop, Math.min(top, maxTop));
  const left = Math.max(PANEL_MARGIN, Math.min(target.x + target.w / 2 - w / 2, W - (insets.right ?? 0) - w - PANEL_MARGIN));
  return { left, top };
}

// ---------- the column of buttons at the right edge (step 11, Р-5.6) ----------

/** Side of a button of the column, the gap between buttons and the padding around them, px (style.css). */
export const COLUMN_BUTTON = 44;
export const COLUMN_GAP = 4;
export const COLUMN_PAD = 4;
/** Places of the column: "Меню", "Выбор" / "Выйти из фокуса", "Отменить", "Повторить", "Вставить", "Показать". */
export const COLUMN_SLOTS = 6;

export function columnSize(columns: number): { w: number; h: number } {
  const span = (n: number) => n * COLUMN_BUTTON + (n - 1) * COLUMN_GAP + 2 * COLUMN_PAD;
  return { w: span(columns), h: span(Math.ceil(COLUMN_SLOTS / columns)) };
}

export interface ColumnPlace {
  top: number;
  columns: number;
}

/**
 * Where the column goes on a screen `H` high: in the middle of the screen, moved only as much as
 * needed to stay below `ceiling` (the minimap) and `floor` px above the bottom (the input zone of
 * text focus with its panel, and the on-screen keyboard). Where one column does not fit between the
 * two, the buttons stand in 2, 3 or 6 columns.
 */
export function placeColumn(H: number, ceiling: number, floor: number): ColumnPlace {
  const free = H - floor - ceiling;
  const columns = [1, 2, 3].find((n) => columnSize(n).h <= free) ?? COLUMN_SLOTS;
  const h = columnSize(columns).h;
  return { columns, top: Math.round(Math.max(ceiling, Math.min((H - h) / 2, H - floor - h))) };
}
