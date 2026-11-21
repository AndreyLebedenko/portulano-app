// Linear extrapolation of the pen (Р-5.3, М-18). Predicted points are drawn on the
// active-stroke layer only and are never stored in the stroke.

import type { InputPoint } from './types';

/** Prediction horizon, ms: at most one 60 Hz frame. */
export const PREDICT_HORIZON_MS = 16;
/** Velocity is estimated over the samples of the last VELOCITY_WINDOW_MS. */
export const VELOCITY_WINDOW_MS = 24;
/** Safety cap against timestamp jitter producing a far-off point, px. */
export const MAX_PREDICT_PX = 40;

/**
 * Predict where the pen will be `horizon` ms after the last sample (screen coords).
 * Returns [] when there is not enough history to estimate velocity.
 */
export function extrapolate(history: readonly InputPoint[], horizon = PREDICT_HORIZON_MS): InputPoint[] {
  const n = history.length;
  if (n < 2 || horizon <= 0) return [];
  const last = history[n - 1]!;
  let ref = history[n - 2]!;
  for (let i = n - 2; i >= 0; i--) {
    const p = history[i]!;
    if (last.t - p.t > VELOCITY_WINDOW_MS) break;
    ref = p;
  }
  const dt = last.t - ref.t;
  if (!(dt > 0)) return [];
  const h = Math.min(horizon, PREDICT_HORIZON_MS);
  let dx = ((last.x - ref.x) / dt) * h;
  let dy = ((last.y - ref.y) / dt) * h;
  const d = Math.hypot(dx, dy);
  if (d === 0) return [];
  if (d > MAX_PREDICT_PX) {
    dx *= MAX_PREDICT_PX / d;
    dy *= MAX_PREDICT_PX / d;
  }
  return [{ ...last, x: last.x + dx, y: last.y + dy, t: last.t + h }];
}
