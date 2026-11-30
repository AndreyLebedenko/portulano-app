// The frame of a lasso selection on the screen (step 10.2). A pasted selection may be tiny (deep zoom: a few
// px) or huge (wider than the screen); the frame must stay visible and easy to grab either way. Pure.

import type { Corner } from '../ink/lasso';
import type { Rect, Vec } from './camera';
import { HANDLE_HIT_PX } from './selection';

/** A frame is never smaller than this on the screen, px (an easy target for the pen; the strokes inside keep their size). */
export const MIN_FRAME_PX = 28;
/** A frame that does not fit the work area is pulled this far inside its edges, px. */
export const FRAME_INSET_PX = 3;

function fit(start: number, len: number, wStart: number, wLen: number): [number, number] {
  if (len < MIN_FRAME_PX) {
    start -= (MIN_FRAME_PX - len) / 2;
    len = MIN_FRAME_PX;
  }
  // Longer than the work area: the edges that are off the screen are pulled to its edge, so the frame is seen.
  if (len > wLen) {
    const lo = wStart + FRAME_INSET_PX;
    const hi = wStart + wLen - FRAME_INSET_PX;
    const a = Math.max(start, lo);
    const b = Math.min(start + len, hi);
    if (b > a) return [a, b - a];
  }
  return [start, len];
}

/**
 * The frame to draw and to grab for a selection whose true rectangle on the screen is `r`, inside the work
 * area `work`: at least MIN_FRAME_PX in each direction (centred on the selection), and, where the selection is
 * longer than the work area, cut to it (a selection wholly outside the work area keeps its place).
 */
export function lassoFrame(r: Rect, work: Rect): Rect {
  const [x, w] = fit(r.x, r.w, work.x, work.w);
  const [y, h] = fit(r.y, r.h, work.y, work.h);
  return { x, y, w, h };
}

/** The frame is drawn and grabbed this much larger than the selection, px in total (half on each side). */
export const LASSO_PAD_PX = 8;
/** Around the centre of the frame a pen-down moves the selection even where the zones of the handles reach (a tiny frame), px. */
export const MOVE_CORE_PX = 8;

export interface FrameHandle {
  handle: Corner;
  x: number;
  y: number;
}

/** The four corner handles, at the corners of the drawn (padded) frame of the selection frame `r`. */
export function lassoHandles(r: Rect): FrameHandle[] {
  const a = LASSO_PAD_PX / 2;
  const x0 = r.x - a;
  const y0 = r.y - a;
  const x1 = r.x + r.w + a;
  const y1 = r.y + r.h + a;
  return [
    { handle: 'nw', x: x0, y: y0 },
    { handle: 'ne', x: x1, y: y0 },
    { handle: 'se', x: x1, y: y1 },
    { handle: 'sw', x: x0, y: y1 },
  ];
}

export type FrameTarget = { kind: 'handle'; handle: Corner } | { kind: 'inside' } | { kind: 'outside' };

/**
 * What a pen-down at the screen point `p` lands on for the frame `r` (as `lassoFrame` returned it): the nearest
 * corner handle within `tol` screen px (the zone does not depend on the depth), else the inside of the frame (with a
 * margin of LASSO_PAD_PX), else outside. The middle of a tiny frame stays "inside", so that it can still be moved.
 */
export function frameTarget(p: Vec, r: Rect, tol = HANDLE_HIT_PX): FrameTarget {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  if (Math.hypot(p.x - cx, p.y - cy) > MOVE_CORE_PX) {
    let best: Corner | null = null;
    let bestD = tol;
    for (const h of lassoHandles(r)) {
      const d = Math.hypot(h.x - p.x, h.y - p.y);
      if (d <= bestD) {
        bestD = d;
        best = h.handle;
      }
    }
    if (best) return { kind: 'handle', handle: best };
  }
  const m = LASSO_PAD_PX;
  const inside = p.x >= r.x - m && p.x <= r.x + r.w + m && p.y >= r.y - m && p.y <= r.y + r.h + m;
  return inside ? { kind: 'inside' } : { kind: 'outside' };
}
