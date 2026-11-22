// Page minimap transforms (Р-6.8, М-2). Pure.
// The minimap shows the page bounds fitted into a box of mapW × mapH CSS px with
// `pad` px margin; its camera maps page → minimap px like any other Camera.

import { toWorld, type Camera, type Rect, type Vec } from './camera';

export const MINIMAP_MAX_W = 200;
export const MINIMAP_MAX_H = 150;
export const MINIMAP_PAD = 4;

/** Minimap size keeping the page's aspect ratio inside the max box (CSS px, integers). */
export function minimapSize(page: Rect, maxW = MINIMAP_MAX_W, maxH = MINIMAP_MAX_H): { w: number; h: number } {
  const k = Math.min(maxW / page.w, maxH / page.h);
  return { w: Math.max(24, Math.round(page.w * k)), h: Math.max(24, Math.round(page.h * k)) };
}

/** page → minimap camera: the page bounds fitted and centred in the map. */
export function minimapCamera(page: Rect, mapW: number, mapH: number, pad = MINIMAP_PAD): Camera {
  const scale = Math.min((mapW - 2 * pad) / page.w, (mapH - 2 * pad) / page.h);
  return {
    x: mapW / 2 - (page.x + page.w / 2) * scale,
    y: mapH / 2 - (page.y + page.h / 2) * scale,
    scale,
  };
}

/** Minimap point (CSS px inside the map) → page point. */
export function minimapToPage(map: Camera, p: Vec): Vec {
  return toWorld(map, p);
}

/** Page camera translated so that the page point `target` is at the viewport centre (scale kept). */
export function centerOn(pageCam: Camera, target: Vec, viewW: number, viewH: number): Camera {
  return { x: viewW / 2 - target.x * pageCam.scale, y: viewH / 2 - target.y * pageCam.scale, scale: pageCam.scale };
}
