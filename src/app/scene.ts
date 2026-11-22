// Pen and annotation styles shared by the focus pen panel and the page toolbar.

/** 3 widths (screen px at drawing time) and 4 colours (0xRRGGBBAA). */
export const WIDTHS_PX = [2, 4, 8] as const;
export const COLORS = [0x1d1d1fff, 0x1e5bd8ff, 0xd62d2dff, 0x1f8a3aff] as const;
/** Eraser radius, screen px. */
export const ERASER_RADIUS_PX = 10;

export function colorHex(c: number): string {
  return `#${(c >>> 8).toString(16).padStart(6, '0')}`;
}
