// Lasso selection inside a focused canvas (Р-6.7, М-9). Pure, local coordinates.

import { strokeBBox, translateStroke, type BBox, type Stroke } from './stroke';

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

/** Stroke list without the `selected` strokes. */
export function deleteSelected(strokes: readonly Stroke[], selected: ReadonlySet<Stroke>): Stroke[] {
  return strokes.filter((s) => !selected.has(s));
}
