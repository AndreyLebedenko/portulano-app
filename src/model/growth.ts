// Page growth (Р-6.2, М-1): the page bounds are the union of its contents
// (objects and annotation strokes), expanded outward to the blockSize grid, at
// least one block. Coordinates are signed, so growth to the left/up never moves
// objects. A hard ceiling limits the size on each axis. Pure functions.

import type { Rect } from '../view/camera';

export const BLOCK_SIZE = 1024;
/** Maximum page width and height, page units. */
export const MAX_PAGE_SIDE = 20_480;

/** Union of rectangles; null for none. */
export function unionRects(rects: Iterable<Rect>): Rect | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Expands [lo, hi] outward to multiples of `block`, at least one block long. */
function snapSpan(lo: number, hi: number, block: number): [number, number] {
  const a = Math.floor(lo / block) * block;
  let b = Math.ceil(hi / block) * block;
  if (b <= a) b = a + block;
  return [a + 0, b + 0]; // + 0: no −0
}

/** Page bounds for the given contents. Empty page → the block at the origin. */
export function pageBoundsOf(contents: Iterable<Rect>, block = BLOCK_SIZE): Rect {
  const u = unionRects(contents);
  if (!u) return { x: 0, y: 0, w: block, h: block };
  const [x0, x1] = snapSpan(u.x, u.x + u.w, block);
  const [y0, y1] = snapSpan(u.y, u.y + u.h, block);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function withinCeiling(bounds: Rect, max = MAX_PAGE_SIDE): boolean {
  return bounds.w <= max && bounds.h <= max;
}

/**
 * May `added` be placed on a page whose contents are `existing`? False when the
 * page would grow past the ceiling (the object / annotation is then not created).
 */
export function canPlace(existing: readonly Rect[], added: Rect, block = BLOCK_SIZE, max = MAX_PAGE_SIDE): boolean {
  if (![added.x, added.y, added.w, added.h].every(Number.isFinite)) return false;
  return withinCeiling(pageBoundsOf([...existing, added], block), max);
}
