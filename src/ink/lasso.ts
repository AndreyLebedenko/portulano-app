// Lasso selection inside a focused canvas (Р-6.7, М-9). Pure, local coordinates.

import { scaleStroke, strokeBBox, translateStroke, type BBox, type Stroke } from './stroke';

/** A stroke is selected when MORE than this share of its points lies inside the lasso. */
export const LASSO_INSIDE_FRACTION = 0.5;

export interface Pt {
  x: number;
  y: number;
}

/** Even-odd (ray casting) point-in-polygon test; the polygon is closed implicitly. */
export function pointInPolygon(p: Pt, poly: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polyBBox(poly: readonly Pt[]): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** Is the stroke selected by the lasso (more than LASSO_INSIDE_FRACTION of its points inside)? */
export function lassoHits(s: Stroke, poly: readonly Pt[], fraction = LASSO_INSIDE_FRACTION): boolean {
  if (poly.length < 3 || s.points.length === 0) return false;
  const b = polyBBox(poly);
  let inside = 0;
  for (const p of s.points) {
    if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && pointInPolygon(p, poly)) inside++;
  }
  return inside > s.points.length * fraction;
}

/** Strokes selected by the lasso polygon, in list order. */
export function lassoSelect(strokes: readonly Stroke[], poly: readonly Pt[], fraction = LASSO_INSIDE_FRACTION): Stroke[] {
  return strokes.filter((s) => lassoHits(s, poly, fraction));
}

/** Union bbox of the strokes (expanded by half width); null when empty. */
export function strokesBBox(strokes: Iterable<Stroke>): BBox | null {
  let b: BBox | null = null;
  for (const s of strokes) {
    const k = strokeBBox(s);
    b = b ? { minX: Math.min(b.minX, k.minX), minY: Math.min(b.minY, k.minY), maxX: Math.max(b.maxX, k.maxX), maxY: Math.max(b.maxY, k.maxY) } : k;
  }
  return b;
}

/**
 * Stroke list with the `selected` strokes shifted by (dx, dy); order kept.
 * Returns the new list and the shifted copies (the new selection).
 */
export function moveSelected(strokes: readonly Stroke[], selected: ReadonlySet<Stroke>, dx: number, dy: number): { strokes: Stroke[]; moved: Stroke[] } {
  const moved: Stroke[] = [];
  const out = strokes.map((s) => {
    if (!selected.has(s)) return s;
    const t = translateStroke(s, dx, dy);
    moved.push(t);
    return t;
  });
  return { strokes: out, moved };
}

/** Union bbox of the points of the strokes alone (no half width); null when empty. */
export function pointsBBox(strokes: Iterable<Stroke>): BBox | null {
  let b: BBox | null = null;
  for (const s of strokes) {
    for (const p of s.points) {
      b = b
        ? { minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }
        : { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    }
  }
  return b;
}

/** The corner handles of the selection frame (step 1.3). */
export type Corner = 'nw' | 'ne' | 'sw' | 'se';

/** Smallest size of the selection a resize can leave, screen px (it never goes below what it already is). */
export const MIN_RESIZE_PX = 8;

/** The corner of `box` that stands still when the handle `h` is dragged: the opposite one. */
export function oppositeCorner(h: Corner, box: BBox): Pt {
  return { x: h.endsWith('e') ? box.minX : box.maxX, y: h.startsWith('s') ? box.minY : box.maxY };
}

export interface ResizeShape {
  /** The handle being dragged. */
  handle: Corner;
  /** Selection rectangle in local units (the points expanded by half the widths: `strokesBBox`). */
  box: BBox;
  /** The same for the points alone (`pointsBBox`): a zero extent on an axis means a line along the other axis. */
  points: BBox;
  /** Screen px per local unit. */
  scale: number;
  /** Frames shorter than this on the screen are drawn and grabbed as this long (lassoFrame.ts): the pen travel is measured against it. */
  minBasePx: number;
}

function axisScale(outwardPx: number, sizeLocal: number, flat: boolean, shape: ResizeShape): number {
  if (flat) return 1; // all the points on one line across this axis: nothing to scale
  const sizePx = sizeLocal * shape.scale;
  const base = Math.max(sizePx, shape.minBasePx);
  const s = (base + outwardPx) / base;
  // Never mirrored, never smaller than MIN_RESIZE_PX on the screen (a selection that is smaller already may not shrink).
  const min = sizePx > 0 ? Math.min(1, MIN_RESIZE_PX / sizePx) : 1;
  return Number.isFinite(s) ? Math.max(s, min) : 1;
}

/**
 * Scale factors of a resize whose pen has travelled (dxPx, dyPx) screen px from the pen-down on the handle:
 * the moved corner follows the pen. The travel is measured against the frame that is drawn (the true size,
 * at least `minBasePx`), so the corner under the pen keeps its place for an ordinary frame and a tiny frame is
 * not scaled by hundreds per pixel. Free: the axes are independent.
 */
export function resizeScales(shape: ResizeShape, dxPx: number, dyPx: number): { sx: number; sy: number } {
  const { box, points, handle } = shape;
  const outX = handle.endsWith('e') ? dxPx : -dxPx;
  const outY = handle.startsWith('s') ? dyPx : -dyPx;
  return {
    sx: axisScale(outX, box.maxX - box.minX, points.maxX - points.minX <= 0, shape),
    sy: axisScale(outY, box.maxY - box.minY, points.maxY - points.minY <= 0, shape),
  };
}

/**
 * Stroke list with the `selected` strokes scaled by (sx, sy) about (ax, ay) (`scaleStroke`); order kept.
 * Returns the new list and the scaled copies (the new selection). With (1, 1) nothing is copied.
 */
export function scaleSelected(
  strokes: readonly Stroke[],
  selected: ReadonlySet<Stroke>,
  ax: number,
  ay: number,
  sx: number,
  sy: number,
): { strokes: Stroke[]; scaled: Stroke[] } {
  const scaled: Stroke[] = [];
  const out = strokes.map((s) => {
    if (!selected.has(s)) return s;
    const t = sx === 1 && sy === 1 ? s : scaleStroke(s, ax, ay, sx, sy);
    scaled.push(t);
    return t;
  });
  return { strokes: out, scaled };
}

/** Stroke list without the `selected` strokes. */
export function deleteSelected(strokes: readonly Stroke[], selected: ReadonlySet<Stroke>): Stroke[] {
  return strokes.filter((s) => !selected.has(s));
}
