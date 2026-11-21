// Finger double-tap: two taps where the second starts ≤ DOUBLE_TAP_MS after the first
// ended and lands ≤ DOUBLE_TAP_DISTANCE px from it.

export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_DISTANCE = 30;
/** A touch counts as a tap if it moved ≤ TAP_SLOP px and lasted ≤ TAP_MAX_MS. */
export const TAP_SLOP = 10;
export const TAP_MAX_MS = 300;

export interface Tap {
  x: number;
  y: number;
  downT: number;
  upT: number;
}

/** @param maxMoved farthest distance (px) the finger got from where it went down */
export function isTap(maxMoved: number, durationMs: number): boolean {
  return maxMoved <= TAP_SLOP && durationMs <= TAP_MAX_MS;
}

export class DoubleTapDetector {
  private last: Tap | null = null;

  /** Feed a completed tap. Returns true if it completes a double-tap (the pair is then consumed). */
  tap(t: Tap): boolean {
    const prev = this.last;
    if (
      prev &&
      t.downT - prev.upT <= DOUBLE_TAP_MS &&
      t.downT >= prev.upT &&
      Math.hypot(t.x - prev.x, t.y - prev.y) <= DOUBLE_TAP_DISTANCE
    ) {
      this.last = null;
      return true;
    }
    this.last = t;
    return false;
  }

  reset(): void {
    this.last = null;
  }
}
