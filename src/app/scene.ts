// Step-0 page: three pre-placed canvas blocks (creating/moving blocks is step 1).

import type { Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';

export interface Block {
  id: string;
  /** Bounds on the page, page units. Deep zoom never changes them. */
  rect: Rect;
  strokes: Stroke[];
  preview: HTMLCanvasElement | null;
  /** Content changed since the preview was built. */
  previewDirty: boolean;
}

export function initialBlocks(): Block[] {
  const mk = (id: string, x: number, y: number, w: number, h: number): Block => ({
    id,
    rect: { x, y, w, h },
    strokes: [],
    preview: null,
    previewDirty: true,
  });
  return [mk('canvas-1', 80, 80, 640, 420), mk('canvas-2', 780, 120, 320, 320), mk('canvas-3', 160, 580, 960, 540)];
}

/**
 * Strokes of a block after loading from storage finished. Loading is async, so the
 * user may already have drawn in the block: keep those strokes, after the loaded ones
 * (they are newer). Never replaces in-memory strokes with stored ones.
 */
export function mergeLoadedStrokes(loaded: readonly Stroke[], drawnMeanwhile: readonly Stroke[]): Stroke[] {
  return [...loaded, ...drawnMeanwhile];
}

export function pageBounds(blocks: readonly Block[]): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of blocks) {
    minX = Math.min(minX, b.rect.x);
    minY = Math.min(minY, b.rect.y);
    maxX = Math.max(maxX, b.rect.x + b.rect.w);
    maxY = Math.max(maxY, b.rect.y + b.rect.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Pen panel: 3 widths (screen px at drawing time) and 4 colours (0xRRGGBBAA). */
export const WIDTHS_PX = [2, 4, 8] as const;
export const COLORS = [0x1d1d1fff, 0x1e5bd8ff, 0xd62d2dff, 0x1f8a3aff] as const;
/** Eraser radius, screen px. */
export const ERASER_RADIUS_PX = 10;
