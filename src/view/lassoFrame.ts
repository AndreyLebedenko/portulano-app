// The frame of a lasso selection on the screen (step 10.2). A pasted selection may be tiny (deep zoom: a few
// px) or huge (wider than the screen); the frame must stay visible and easy to grab either way. Pure.

import type { Rect } from './camera';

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
