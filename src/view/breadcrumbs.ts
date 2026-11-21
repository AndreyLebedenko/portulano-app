// Deep-zoom breadcrumbs (Р-6.7). Pure state machine, time is passed in.
//
// - ×1 always exists and is never removed.
// - A new crumb is added once the scale has not changed for CRUMB_SETTLE_MS and the
//   current scale is more than CRUMB_RATIO times the last crumb's scale (deeper).
// - Zooming out below a crumb's scale removes that crumb and all deeper ones.

import type { Camera } from './camera';

export const CRUMB_SETTLE_MS = 300;
export const CRUMB_RATIO = 2;

export interface Crumb {
  scale: number;
  /** Inner camera to return to. */
  camera: Camera;
}

export class Breadcrumbs {
  private list: Crumb[];
  private current: Camera;
  private lastScaleChange: number;

  constructor(root: Camera, now: number) {
    this.list = [{ scale: root.scale, camera: { ...root } }];
    this.current = { ...root };
    this.lastScaleChange = now;
  }

  get crumbs(): readonly Crumb[] {
    return this.list;
  }

  /** Report the current camera. Call on every camera change. */
  observe(cam: Camera, now: number): void {
    if (cam.scale !== this.current.scale) this.lastScaleChange = now;
    this.current = { ...cam };
    // Zoomed out below some crumb: drop it and everything deeper (×1 is kept).
    let keep = this.list.length;
    while (keep > 1 && cam.scale < this.list[keep - 1]!.scale) keep--;
    if (keep < this.list.length) this.list = this.list.slice(0, keep);
  }

  /** Call periodically (each frame). Returns true if the crumb list changed. */
  tick(now: number): boolean {
    if (now - this.lastScaleChange < CRUMB_SETTLE_MS) return false;
    const last = this.list[this.list.length - 1]!;
    if (this.current.scale > last.scale * CRUMB_RATIO) {
      this.list = [...this.list, { scale: this.current.scale, camera: { ...this.current } }];
      return true;
    }
    return false;
  }
}

/** Label like ×1, ×4, ×12.4, ×350. */
export function crumbLabel(scale: number): string {
  if (scale >= 100) return `×${Math.round(scale)}`;
  const r = Math.round(scale * 10) / 10;
  return `×${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}`;
}
