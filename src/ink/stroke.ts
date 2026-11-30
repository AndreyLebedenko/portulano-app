// Stroke model of a canvas block (Р-6.3, М-7).
// Points are in the block's LOCAL coordinates, float64.

export const Tool = {
  Pen: 0,
} as const;
export type Tool = (typeof Tool)[keyof typeof Tool];

export interface InkPoint {
  x: number;
  y: number;
  /** 0..1 */
  pressure: number;
  /** Degrees, −90..90 (Pointer Events). Absent if the device does not report tilt. */
  tiltX?: number;
  tiltY?: number;
  /** Milliseconds since the first point of the stroke. */
  t: number;
}

export interface Stroke {
  /** Tool id, see `Tool`; unknown ids from newer files are kept as-is. */
  tool: number;
  /** 0xRRGGBBAA */
  color: number;
  /** Nominal diameter in local units; always float32-representable (stored as float32). */
  width: number;
  /** Quantization step in local units; a power of two. */
  quantStep: number;
  points: InkPoint[];
}

/** quantStep must be ≤ 1/16 screen pixel at the scale where the stroke was drawn. */
export const QUANT_FRACTION_OF_PIXEL = 16;

/**
 * Largest power of two not exceeding 1 / (16 · scale).
 * `scale` = screen pixels per local unit at the moment the stroke was finished.
 */
export function chooseQuantStep(scale: number): number {
  if (!(scale > 0) || !Number.isFinite(scale)) throw new RangeError(`bad scale: ${scale}`);
  const limit = 1 / (QUANT_FRACTION_OF_PIXEL * scale);
  let e = Math.floor(Math.log2(limit));
  // Math.log2 may be off by one ulp near exact powers of two: correct both ways.
  while (2 ** e > limit) e--;
  while (2 ** (e + 1) <= limit) e++;
  return 2 ** e;
}

/** Width given in screen pixels at drawing time → local units, float32-exact. */
export function widthToLocal(widthPx: number, scale: number): number {
  return Math.fround(widthPx / scale);
}

/**
 * Copy of the stroke shifted by (dx, dy) local units: float64 addition to every
 * point; tool, colour, width and quantStep are unchanged (the .ink format is too).
 */
export function translateStroke(s: Stroke, dx: number, dy: number): Stroke {
  return { ...s, points: s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) };
}

/**
 * Largest power of two not exceeding `step · k` (the .ink format documents quantStep as a power of two,
 * and the codec writes it as float64). Shrinking by `k` keeps the step at most `k` times the old one, so the
 * error relative to the drawing does not grow; enlarging gives a proportionally coarser step. A factor within 1e-9
 * (relative) below a power of two counts as that power: a drag that gives exactly ×4 on the screen is ×3.9999999 in float.
 */
export function scaleQuantStep(step: number, k: number): number {
  const limit = step * k * (1 + 1e-9);
  if (!(limit > 0) || !Number.isFinite(limit)) return step;
  let e = Math.floor(Math.log2(limit));
  while (2 ** e > limit) e--;
  while (2 ** (e + 1) <= limit) e++;
  return 2 ** e;
}

/**
 * Copy of the stroke scaled by (sx, sy) about the point (ax, ay), local units: `x' = ax + (x − ax)·sx`,
 * `y' = ay + (y − ay)·sy` for every point (float64); pressure, tilt, time, tool and colour are kept.
 * The width is multiplied by √(sx·sy) (float32-exact, as stored) and quantStep by min(sx, sy)
 * (rounded down to a power of two, see `scaleQuantStep`).
 */
export function scaleStroke(s: Stroke, ax: number, ay: number, sx: number, sy: number): Stroke {
  return {
    ...s,
    width: Math.fround(s.width * Math.sqrt(sx * sy)),
    quantStep: scaleQuantStep(s.quantStep, Math.min(sx, sy)),
    points: s.points.map((p) => ({ ...p, x: ax + (p.x - ax) * sx, y: ay + (p.y - ay) * sy })),
  };
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Bounding box of the stroke's points expanded by half its width. */
export function strokeBBox(s: Stroke): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const r = s.width / 2;
  return { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r };
}

export function bboxIntersects(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** CSS colour from 0xRRGGBBAA. */
export function colorToCss(c: number): string {
  const r = Math.floor(c / 0x1000000) & 0xff;
  const g = (c >>> 16) & 0xff;
  const b = (c >>> 8) & 0xff;
  const a = (c & 0xff) / 255;
  return `rgba(${r},${g},${b},${a})`;
}
