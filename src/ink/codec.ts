// .ink codec (Р-2.2). The byte layout is documented in docs/ink-format.md;
// keep the two in sync (a test compares the documented example byte by byte).

import { ByteReader, ByteWriter } from './bytes';
import type { InkPoint, Stroke } from './stroke';

export const INK_MAGIC = [0x57, 0x49, 0x4e, 0x4b] as const; // "WINK"
export const INK_VERSION = 1;
export const FLAG_HAS_TILT = 0x01;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 0..1 → 0..255; values outside 0..1 are clamped, NaN → 0. */
export function encodePressure(p: number): number {
  if (Number.isNaN(p)) return 0;
  return Math.round(clamp(p, 0, 1) * 255);
}

/** Degrees −90..90 → 0..180 (stored value = tilt + 90). */
export function encodeTilt(deg: number): number {
  if (Number.isNaN(deg)) return 90;
  return Math.round(clamp(deg, -90, 90)) + 90;
}

function hasTilt(p: InkPoint): boolean {
  return p.tiltX !== undefined && p.tiltY !== undefined && Number.isFinite(p.tiltX) && Number.isFinite(p.tiltY);
}

function checkFinite(v: number, what: string): void {
  if (!Number.isFinite(v)) throw new RangeError(`${what} is not finite: ${v}`);
}

function writeStroke(w: ByteWriter, s: Stroke): void {
  const n = s.points.length;
  if (n === 0) throw new RangeError('stroke without points');
  if (!(s.quantStep > 0) || !Number.isFinite(s.quantStep)) throw new RangeError(`bad quantStep: ${s.quantStep}`);
  checkFinite(s.width, 'width');
  const tilt = s.points.every(hasTilt);

  w.u8(s.tool);
  w.u8(tilt ? FLAG_HAS_TILT : 0);
  w.u32(s.color);
  w.f32(s.width);
  w.f64(s.quantStep);
  const ox = s.points[0]!.x;
  const oy = s.points[0]!.y;
  checkFinite(ox, 'x');
  checkFinite(oy, 'y');
  w.f64(ox);
  w.f64(oy);
  w.varint(n);

  // Deltas are taken between QUANTIZED positions (integers in quantStep units
  // relative to origin), so rounding errors never accumulate along the stroke.
  let prevQx = 0;
  let prevQy = 0;
  let prevT = 0;
  for (const p of s.points) {
    checkFinite(p.x, 'x');
    checkFinite(p.y, 'y');
    const qx = Math.round((p.x - ox) / s.quantStep) + 0; // + 0 turns −0 into 0
    const qy = Math.round((p.y - oy) / s.quantStep) + 0;
    w.zigzag(qx - prevQx);
    w.zigzag(qy - prevQy);
    prevQx = qx;
    prevQy = qy;
    w.u8(encodePressure(p.pressure));
    if (tilt) {
      w.u8(encodeTilt(p.tiltX!));
      w.u8(encodeTilt(p.tiltY!));
    }
    const tq = Number.isFinite(p.t) ? Math.round(p.t) : prevT;
    const dt = Math.max(0, tq - prevT);
    w.varint(dt);
    prevT += dt;
  }
}

export function encodeInk(strokes: readonly Stroke[]): Uint8Array {
  const w = new ByteWriter(64 + strokes.length * 64);
  w.bytes(INK_MAGIC);
  w.u8(INK_VERSION);
  w.varint(strokes.length);
  for (const s of strokes) writeStroke(w, s);
  return w.finish();
}

function readStroke(r: ByteReader): Stroke {
  const tool = r.u8();
  const flags = r.u8();
  const tilt = (flags & FLAG_HAS_TILT) !== 0;
  const color = r.u32();
  const width = r.f32();
  const quantStep = r.f64();
  if (!(quantStep > 0) || !Number.isFinite(quantStep)) throw new RangeError(`bad quantStep: ${quantStep}`);
  const ox = r.f64();
  const oy = r.f64();
  const n = r.varint();
  if (n === 0) throw new RangeError('stroke without points');
  const points: InkPoint[] = [];
  let qx = 0;
  let qy = 0;
  let t = 0;
  for (let i = 0; i < n; i++) {
    qx += r.zigzag();
    qy += r.zigzag();
    const pressure = r.u8() / 255;
    const p: InkPoint = { x: ox + qx * quantStep, y: oy + qy * quantStep, pressure, t: 0 };
    if (tilt) {
      p.tiltX = r.u8() - 90;
      p.tiltY = r.u8() - 90;
    }
    t += r.varint();
    p.t = t;
    points.push(p);
  }
  return { tool, color, width, quantStep, points };
}

export function decodeInk(data: Uint8Array): Stroke[] {
  const r = new ByteReader(data);
  const magic = r.bytes(4);
  if (!INK_MAGIC.every((b, i) => magic[i] === b)) throw new Error('not an .ink file (bad magic)');
  const version = r.u8();
  if (version !== INK_VERSION) throw new Error(`unsupported .ink version ${version}`);
  const count = r.varint();
  const strokes: Stroke[] = [];
  for (let i = 0; i < count; i++) strokes.push(readStroke(r));
  if (r.remaining !== 0) throw new Error(`${r.remaining} trailing bytes after last stroke`);
  return strokes;
}

export interface RoundTripReport {
  strokes: number;
  points: number;
  bytes: number;
  /** Max |coordinate error| over all points, in units of each stroke's quantStep. */
  maxDeviationSteps: number;
}

/** Encode → decode → compare coordinates (К-4 check used by the diagnostics panel). */
export function checkRoundTrip(strokes: readonly Stroke[]): RoundTripReport {
  const bytes = encodeInk(strokes);
  const back = decodeInk(bytes);
  if (back.length !== strokes.length) throw new Error(`stroke count ${strokes.length} → ${back.length}`);
  let maxDev = 0;
  let points = 0;
  strokes.forEach((s, i) => {
    const d = back[i]!;
    if (d.points.length !== s.points.length) throw new Error(`stroke ${i}: point count changed`);
    s.points.forEach((p, j) => {
      const q = d.points[j]!;
      const dev = Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) / s.quantStep;
      if (!(dev <= maxDev)) maxDev = dev; // also propagates NaN
      points++;
    });
  });
  return { strokes: strokes.length, points, bytes: bytes.length, maxDeviationSteps: maxDev };
}
