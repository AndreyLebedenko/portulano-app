// Moving and resizing a block within the page ceiling (Р-6.2, М-4). Pure.
//
// The page bounds are the union of contents snapped outward to the block grid
// (growth.ts). On each axis that union fits the ceiling M exactly when some
// grid-aligned window [kB, kB + M] contains it, so the axes are independent and
// the allowed positions can be computed in closed form: a block dragged past the
// ceiling stops at the last allowed position ("упирается") instead of being refused.

import type { Rect } from '../view/camera';
import { BLOCK_SIZE, MAX_PAGE_SIDE, unionRects } from './growth';

/** Minimum block size (task 1.2). */
export const MIN_BLOCK_W = 160;
export const MIN_BLOCK_H = 120;

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Span [lo, hi] of the other contents on one axis; null when there are none. */
type Span = readonly [number, number] | null;

export interface Limits {
  block: number;
  max: number;
  minW: number;
  minH: number;
}

export const DEFAULT_LIMITS: Limits = { block: BLOCK_SIZE, max: MAX_PAGE_SIDE, minW: MIN_BLOCK_W, minH: MIN_BLOCK_H };

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function spans(others: readonly Rect[]): { x: Span; y: Span } {
  const u = unionRects(others);
  return u ? { x: [u.x, u.x + u.w], y: [u.y, u.y + u.h] } : { x: null, y: null };
}

/**
 * Position on one axis for a segment of length `len` dragged from `from` (allowed)
 * towards `to`: `to` clamped into the range of allowed positions connected to `from`.
 */
export function moveAxis(others: Span, len: number, from: number, to: number, B: number, M: number): number {
  if (len > M) return from;
  // Allowed positions: union over windows k of [kB, kB + M − len], k such that the window holds the others.
  const kLo = others ? Math.ceil((others[1] - M) / B) : -Infinity;
  const kHi = others ? Math.floor(others[0] / B) : Infinity;
  if (kLo > kHi) return from; // the others alone already exceed the ceiling
  if (M - len >= B) return clamp(to, kLo * B, kHi * B + M - len); // consecutive windows overlap
  // Gaps between windows (a block almost as large as the ceiling): stay in the window holding `from`.
  const k = clamp(Math.floor(from / B), kLo, kHi);
  if (from < k * B || from > k * B + M - len) return from;
  return clamp(to, k * B, k * B + M - len);
}

/** Highest allowed position of the high edge when the low edge stays at `lo`. */
function highLimit(others: Span, lo: number, B: number, M: number): number {
  return Math.floor(Math.min(others ? others[0] : lo, lo) / B) * B + M;
}

/** Lowest allowed position of the low edge when the high edge stays at `hi`. */
function lowLimit(others: Span, hi: number, B: number, M: number): number {
  return Math.ceil((Math.max(others ? others[1] : hi, hi) - M) / B) * B;
}

/** Block moved by (dx, dy) from `start`, stopped at the ceiling. `others`: the rest of the page contents. */
export function moveRect(start: Rect, dx: number, dy: number, others: readonly Rect[], lim: Limits = DEFAULT_LIMITS): Rect {
  const s = spans(others);
  return {
    x: moveAxis(s.x, start.w, start.x, start.x + dx, lim.block, lim.max),
    y: moveAxis(s.y, start.h, start.y, start.y + dy, lim.block, lim.max),
    w: start.w,
    h: start.h,
  };
}

/** Which edges a handle moves on each axis: −1 low (left/top), +1 high, 0 none. */
export function handleEdges(h: Handle): { x: -1 | 0 | 1; y: -1 | 0 | 1 } {
  return {
    x: h.includes('w') ? -1 : h.includes('e') ? 1 : 0,
    y: h.startsWith('n') ? -1 : h.startsWith('s') ? 1 : 0,
  };
}

function resizeAxis(others: Span, lo: number, hi: number, edge: -1 | 0 | 1, d: number, min: number, B: number, M: number): [number, number] {
  if (edge === 1) {
    // The ceiling wins over the minimum size (they never conflict for blocks below M − B).
    return [lo, Math.min(Math.max(hi + d, lo + min), highLimit(others, lo, B, M))];
  }
  if (edge === -1) return [Math.max(Math.min(lo + d, hi - min), lowLimit(others, hi, B, M)), hi];
  return [lo, hi];
}

/**
 * Block resized by dragging handle `h` by (dx, dy) page units from `start`: the
 * opposite edges stay, the size does not go below the minimum, the page does not
 * go past the ceiling.
 */
export function resizeRect(start: Rect, h: Handle, dx: number, dy: number, others: readonly Rect[], lim: Limits = DEFAULT_LIMITS): Rect {
  const s = spans(others);
  const e = handleEdges(h);
  const [x0, x1] = resizeAxis(s.x, start.x, start.x + start.w, e.x, dx, lim.minW, lim.block, lim.max);
  const [y0, y1] = resizeAxis(s.y, start.y, start.y + start.h, e.y, dy, lim.minH, lim.block, lim.max);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
