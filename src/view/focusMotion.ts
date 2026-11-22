// Camera animations of focus mode (enter, exit, crumbs): the page camera, the inner
// camera of the focused canvas and the opacity of the focus layer (the canvas drawn
// over the whole work area with the dimming outside the block window) move together,
// so the dimming appears and disappears with the camera, without a jump. Pure.

import { easeInOut, lerpCamera, type Camera } from './camera';

export interface Motion {
  start: number;
  dur: number;
  fromPage: Camera;
  toPage: Camera;
  fromInner: Camera;
  toInner: Camera;
  /** Opacity of the focus layer: 0 on the page, 1 in focus. */
  fromMix: number;
  toMix: number;
}

export interface MotionFrame {
  page: Camera;
  inner: Camera;
  mix: number;
  /** The motion reached its end (the values are exactly the targets). */
  done: boolean;
}

/**
 * State of `m` at time `now` in a W × H viewport; `block` is the size of the focused
 * block (the inner camera is interpolated in its space), null when there is none.
 */
export function focusMotion(m: Motion, now: number, W: number, H: number, block: { w: number; h: number } | null): MotionFrame {
  const raw = Math.min(1, Math.max(0, (now - m.start) / m.dur));
  if (raw >= 1) return { page: m.toPage, inner: m.toInner, mix: m.toMix, done: true };
  const t = easeInOut(raw);
  return {
    page: lerpCamera(m.fromPage, m.toPage, t, W, H),
    inner: block ? lerpCamera(m.fromInner, m.toInner, t, block.w, block.h) : m.toInner,
    mix: m.fromMix + (m.toMix - m.fromMix) * t,
    done: false,
  };
}
