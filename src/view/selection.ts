// "Выбор" tool (Р-6.10, М-6): what the pen landed on. Pure.
// Handle hit tolerance is in SCREEN pixels, so it does not depend on the page scale.

import { HANDLES, type Handle } from '../model/placement';
import { toWorld, type Camera, type Rect, type Vec } from './camera';

/** Handle hit radius, screen px (task: at least 22 px, for pen and finger). */
export const HANDLE_HIT_PX = 22;
/**
 * Side (middle) handles are active only when that side is at least this long on
 * screen; otherwise a small block would be covered by handles and could not be
 * grabbed for moving. Corner handles are always active.
 */
export const SIDE_HANDLE_MIN_PX = 4 * HANDLE_HIT_PX;

export interface HandlePoint {
  handle: Handle;
  x: number;
  y: number;
}

/**
 * Handles of a text block: only the left and right side, which change the width
 * (its height follows the content). They stay active however low the block is.
 */
export const WIDTH_HANDLES: readonly Handle[] = ['w', 'e'];

/**
 * Active handles of a block whose SCREEN rectangle is `r`. `only`: the block's
 * handle set (a text block: WIDTH_HANDLES), always active; default: all 8 with the
 * side-length rule above.
 */
export function handlePoints(r: Rect, only?: readonly Handle[]): HandlePoint[] {
  const xs = { w: r.x, c: r.x + r.w / 2, e: r.x + r.w };
  const ys = { n: r.y, c: r.y + r.h / 2, s: r.y + r.h };
  const out: HandlePoint[] = [];
  for (const h of only ?? HANDLES) {
    const hx = h.includes('w') ? 'w' : h.includes('e') ? 'e' : 'c';
    const hy = h.startsWith('n') ? 'n' : h.startsWith('s') ? 's' : 'c';
    if (!only && hx === 'c' && r.w < SIDE_HANDLE_MIN_PX) continue;
    if (!only && hy === 'c' && r.h < SIDE_HANDLE_MIN_PX) continue;
    out.push({ handle: h, x: xs[hx], y: ys[hy] });
  }
  return out;
}

export type SelectTarget<T> =
  | { kind: 'handle'; handle: Handle }
  | { kind: 'inside' }
  | { kind: 'object'; obj: T }
  | { kind: 'empty' };

/**
 * Target of a pen-down at SCREEN point `p` with the "Выбор" tool, in priority
 * order: a handle of the selected block (nearest within `tol` screen px), the
 * inside of the selected block, another block (`hit`, page coordinates), empty space.
 */
export function selectTarget<T>(
  p: Vec,
  cam: Camera,
  selected: Rect | null,
  hit: (pagePoint: Vec) => T | undefined,
  tol = HANDLE_HIT_PX,
  only?: readonly Handle[],
): SelectTarget<T> {
  const w = toWorld(cam, p);
  if (selected) {
    const r = { x: selected.x * cam.scale + cam.x, y: selected.y * cam.scale + cam.y, w: selected.w * cam.scale, h: selected.h * cam.scale };
    let best: Handle | null = null;
    let bestD = tol;
    for (const hp of handlePoints(r, only)) {
      const d = Math.hypot(hp.x - p.x, hp.y - p.y);
      if (d <= bestD) {
        bestD = d;
        best = hp.handle;
      }
    }
    if (best) return { kind: 'handle', handle: best };
    if (w.x >= selected.x && w.x <= selected.x + selected.w && w.y >= selected.y && w.y <= selected.y + selected.h) return { kind: 'inside' };
  }
  const obj = hit(w);
  return obj === undefined ? { kind: 'empty' } : { kind: 'object', obj };
}
