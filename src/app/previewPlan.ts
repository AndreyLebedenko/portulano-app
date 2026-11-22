// Preview LOD and memory budget (Р-7.3, М-10, К-5). Pure decisions; the DOM side
// is previews.ts.
//
// Resolution: a preview has a density (bitmap px per page unit) that is a power of
// two ≥ the density the block needs on screen (page scale × devicePixelRatio), so
// small zoom changes do not cause rebuilds. A bitmap side never exceeds
// PREVIEW_MAX_SIDE; when the screen needs more than that, the block is drawn as
// vectors (culled) instead.
//
// Memory: all previews together (including the one being built) stay within
// PREVIEW_BUDGET_BYTES. On iPad Safari kills the tab when canvas memory runs out:
// 30 previews of 2048 px per side (≈ 11 MB each for a 640×420 block) do not fit.

import type { Rect } from '../view/camera';

export const PREVIEW_BUDGET_BYTES = 96 * 1024 * 1024;
export const PREVIEW_MAX_SIDE = 2048;
/** Lowest density worth building (1 px per 64 page units). */
export const MIN_DENSITY = 1 / 64;
const BYTES_PER_PX = 4;

export interface PreviewSize {
  density: number;
  w: number;
  h: number;
  bytes: number;
}

/** Largest density whose bitmap fits PREVIEW_MAX_SIDE for this rectangle. */
export function maxDensity(rect: Rect, maxSide = PREVIEW_MAX_SIDE): number {
  return Math.min(maxSide / Math.max(1, rect.w), maxSide / Math.max(1, rect.h));
}

export function previewSize(rect: Rect, density: number): PreviewSize {
  const w = Math.max(1, Math.ceil(rect.w * density));
  const h = Math.max(1, Math.ceil(rect.h * density));
  return { density, w, h, bytes: w * h * BYTES_PER_PX };
}

export type LodChoice = { kind: 'preview'; density: number } | { kind: 'vector' };

/**
 * LOD for a block of `rect` (page units) shown at `screenDensity` device px per page
 * unit. Power-of-two density not below the need; vector when even the largest
 * allowed bitmap would be magnified.
 */
export function chooseLod(rect: Rect, screenDensity: number, maxSide = PREVIEW_MAX_SIDE): LodChoice {
  const cap = maxDensity(rect, maxSide);
  if (screenDensity > cap) return { kind: 'vector' };
  let d = 2 ** Math.ceil(Math.log2(Math.max(screenDensity, MIN_DENSITY)));
  if (d > cap) d = cap; // need ≤ cap < next power of two
  return { kind: 'preview', density: d };
}

export interface CacheEntryInfo {
  id: string;
  bytes: number;
  /** Distance of the block from the viewport, page units (0 = visible). */
  distance: number;
}

/**
 * Which cached previews to free so that `incomingBytes` more fit into `budget`:
 * farthest from the viewport first, never one in `keep`. `fits` is false when even
 * freeing every allowed entry is not enough.
 */
export function planEviction(
  entries: readonly CacheEntryInfo[],
  incomingBytes: number,
  budget: number,
  keep: ReadonlySet<string> = new Set(),
): { evict: string[]; fits: boolean } {
  let total = incomingBytes;
  for (const e of entries) total += e.bytes;
  const evict: string[] = [];
  if (total <= budget) return { evict, fits: true };
  const candidates = entries.filter((e) => !keep.has(e.id)).sort((a, b) => b.distance - a.distance || b.bytes - a.bytes);
  for (const e of candidates) {
    if (total <= budget) break;
    evict.push(e.id);
    total -= e.bytes;
  }
  return { evict, fits: total <= budget };
}

/**
 * Highest density ≤ `density` (halving) whose preview fits in `available` bytes;
 * null if not even MIN_DENSITY fits.
 */
export function fitDensity(rect: Rect, density: number, available: number): number | null {
  for (let d = density; d >= MIN_DENSITY; d /= 2) if (previewSize(rect, d).bytes <= available) return d;
  return null;
}

/** Gap between a rectangle and the viewport rectangle (0 when they overlap). */
export function rectDistance(a: Rect, b: Rect): number {
  const dx = Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.hypot(dx, dy);
}

export interface BuildRequest {
  id: string;
  density: number;
  distance: number;
  /** A preview exists (maybe of another density or stale) and is being shown meanwhile. */
  hasSomething: boolean;
}

/** Build order: blocks with nothing to show first, then nearest to the viewport. */
export function nextBuild(requests: readonly BuildRequest[]): BuildRequest | undefined {
  let best: BuildRequest | undefined;
  for (const r of requests) {
    if (
      !best ||
      (best.hasSomething && !r.hasSomething) ||
      (best.hasSomething === r.hasSomething && r.distance < best.distance)
    )
      best = r;
  }
  return best;
}
