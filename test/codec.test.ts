import { describe, expect, it } from 'vitest';
import inkFormatDoc from '../docs/ink-format.md?raw';
import { checkRoundTrip, decodeInk, encodeInk } from '../src/ink/codec';
import { Tool, chooseQuantStep, widthToLocal, type InkPoint, type Stroke } from '../src/ink/stroke';

function stroke(points: InkPoint[], quantStep: number, extra: Partial<Stroke> = {}): Stroke {
  return { tool: Tool.Pen, color: 0x1e5bd8ff, width: Math.fround(1.5), quantStep, points, ...extra };
}

/** Deterministic pseudo-random generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A wiggly stroke drawn at `scale` screen px per local unit, ~1–3 px between samples. */
function drawnStroke(seed: number, scale: number, n: number, x0: number, y0: number, tilt = true): Stroke {
  const r = rng(seed);
  const pts: InkPoint[] = [];
  let x = x0, y = y0, t = 0;
  for (let i = 0; i < n; i++) {
    const p: InkPoint = { x, y, pressure: r(), t };
    if (tilt) {
      p.tiltX = Math.round(r() * 120 - 60) + 0; // + 0: no −0
      p.tiltY = Math.round(r() * 120 - 60) + 0;
    }
    pts.push(p);
    x += ((r() * 4 - 1) / scale) * 1.000123;
    y += ((r() * 4 - 2) / scale) * 0.999871;
    t += 4 + Math.floor(r() * 5);
  }
  return stroke(pts, chooseQuantStep(scale), { width: widthToLocal(4, scale) });
}

function maxDevSteps(a: Stroke, b: Stroke): number {
  let m = 0;
  a.points.forEach((p, i) => {
    const q = b.points[i]!;
    m = Math.max(m, Math.abs(p.x - q.x) / a.quantStep, Math.abs(p.y - q.y) / a.quantStep);
  });
  return m;
}

describe('chooseQuantStep', () => {
  it('is the largest power of two ≤ 1 / (16 · scale)', () => {
    expect(chooseQuantStep(1)).toBe(2 ** -4);
    expect(chooseQuantStep(2)).toBe(2 ** -5);
    expect(chooseQuantStep(12)).toBe(2 ** -8); // 1/192 = 0.0052; 2^-8 = 0.0039 ≤ it < 2^-7
    expect(chooseQuantStep(0.25)).toBe(0.25); // 1/(16·0.25) = 0.25 exactly
  });

  it('matches the definition across scales, including exact powers of two', () => {
    for (const scale of [0.25, 0.3, 0.5, 1, 1.5, 3, 7.99, 8, 12, 12.4, 100, 1000, 10_000, 20_000, 1 / 3]) {
      const q = chooseQuantStep(scale);
      const limit = 1 / (16 * scale);
      expect(Number.isInteger(Math.log2(q))).toBe(true);
      expect(q).toBeLessThanOrEqual(limit);
      expect(q * 2).toBeGreaterThan(limit);
    }
  });

  it('rejects non-positive scale', () => {
    expect(() => chooseQuantStep(0)).toThrow();
    expect(() => chooseQuantStep(-1)).toThrow();
  });
});

describe('.ink codec round-trip', () => {
  it('×1: coordinates within quantStep/2, everything else exact', () => {
    const s = drawnStroke(1, 1, 200, 123.456, -78.9);
    const [d] = decodeInk(encodeInk([s]));
    expect(maxDevSteps(s, d!)).toBeLessThanOrEqual(0.5);
    expect(d!.points).toHaveLength(200);
    expect(d!.tool).toBe(s.tool);
    expect(d!.color).toBe(s.color);
    expect(d!.width).toBe(s.width);
    expect(d!.quantStep).toBe(s.quantStep);
    expect(d!.points[0]!.x).toBe(s.points[0]!.x); // origin is not quantized
    expect(d!.points[0]!.y).toBe(s.points[0]!.y);
    s.points.forEach((p, i) => {
      const q = d!.points[i]!;
      expect(Math.abs(q.pressure - p.pressure)).toBeLessThanOrEqual(0.5 / 255 + 1e-12);
      expect(q.tiltX).toBe(p.tiltX);
      expect(q.tiltY).toBe(p.tiltY);
      expect(q.t).toBe(p.t);
    });
  });

  it('×12 (К-4): within quantStep/2', () => {
    const s = drawnStroke(2, 12, 300, 300.123, 211.987);
    expect(s.quantStep).toBe(2 ** -8);
    const [d] = decodeInk(encodeInk([s]));
    expect(maxDevSteps(s, d!)).toBeLessThanOrEqual(0.5);
  });

  it('checkRoundTrip reports the max deviation in quantStep units', () => {
    const strokes = [drawnStroke(3, 12, 50, 10, 10), drawnStroke(4, 1, 50, 5, 5)];
    const r = checkRoundTrip(strokes);
    expect(r.strokes).toBe(2);
    expect(r.points).toBe(100);
    expect(r.maxDeviationSteps).toBeGreaterThan(0.1);
    expect(r.maxDeviationSteps).toBeLessThanOrEqual(0.5);
  });

  it('deltas are taken from the QUANTIZED previous point: no drift over many sub-step moves', () => {
    // Each move is 0.4 step: rounding every delta on its own would give 0 and drift by 0.4 step per point.
    const q = 2 ** -6;
    const pts: InkPoint[] = [];
    for (let i = 0; i < 100; i++) pts.push({ x: 1 + i * 0.4 * q, y: 2 - i * 0.6 * q, pressure: 0.5, t: i });
    const s = stroke(pts, q);
    const [d] = decodeInk(encodeInk([s]));
    expect(maxDevSteps(s, d!)).toBeLessThanOrEqual(0.5);
  });

  it('single-point stroke', () => {
    const s = stroke([{ x: 3.3, y: -4.4, pressure: 0.7, t: 0 }], 2 ** -4);
    const [d] = decodeInk(encodeInk([s]));
    expect(d!.points).toEqual([{ x: 3.3, y: -4.4, pressure: 179 / 255, t: 0 }]);
  });

  it('negative coordinates', () => {
    const s = drawnStroke(5, 3, 80, -5000.25, -0.001);
    const [d] = decodeInk(encodeInk([s]));
    expect(maxDevSteps(s, d!)).toBeLessThanOrEqual(0.5);
    expect(d!.points.every((p) => p.x < 0)).toBe(true);
  });

  it('large coordinates at deep zoom (×10 000): deltas beyond 2^31 steps', () => {
    const scale = 10_000;
    const q = chooseQuantStep(scale);
    expect(q).toBe(2 ** -18);
    const pts: InkPoint[] = [
      { x: 1e6, y: -1e6, pressure: 0.5, t: 0 },
      { x: 1e6 + 1e-4, y: -1e6 - 3e-5, pressure: 0.5, t: 5 },
      { x: 1e6 + 5000.123456, y: -1e6 + 4000.654321, pressure: 0.5, t: 10 }, // ~1.3e9 steps away
      { x: 1e6 + 5000.123457, y: -1e6 + 4000.654322, pressure: 0.5, t: 15 },
    ];
    const s = stroke(pts, q, { width: widthToLocal(4, scale) });
    const [d] = decodeInk(encodeInk([s]));
    expect(maxDevSteps(s, d!)).toBeLessThanOrEqual(0.5 + 1e-6);
  });

  it('pressure outside 0..1 is clamped (and NaN → 0)', () => {
    const s = stroke(
      [
        { x: 0, y: 0, pressure: 1.5, t: 0 },
        { x: 1, y: 0, pressure: -0.2, t: 1 },
        { x: 2, y: 0, pressure: 1, t: 2 },
        { x: 3, y: 0, pressure: 0, t: 3 },
        { x: 4, y: 0, pressure: NaN, t: 4 },
      ],
      2 ** -4,
    );
    const [d] = decodeInk(encodeInk([s]));
    expect(d!.points.map((p) => p.pressure)).toEqual([1, 0, 1, 0, 0]);
  });

  it('missing tilt: flag off, no tilt bytes; partially missing tilt drops tilt for the stroke', () => {
    const noTilt = drawnStroke(6, 1, 10, 0, 0, false);
    const withTilt = drawnStroke(6, 1, 10, 0, 0, true);
    const a = encodeInk([noTilt]);
    const b = encodeInk([withTilt]);
    expect(b.length - a.length).toBe(20); // 2 bytes per point
    expect(a[7]).toBe(0); // flags byte of the first stroke
    expect(b[7]).toBe(1);
    const [d] = decodeInk(a);
    expect(d!.points.every((p) => p.tiltX === undefined && p.tiltY === undefined)).toBe(true);

    const partial = drawnStroke(7, 1, 5, 0, 0, true);
    delete partial.points[2]!.tiltY;
    const [dp] = decodeInk(encodeInk([partial]));
    expect(dp!.points.every((p) => p.tiltX === undefined)).toBe(true);
  });

  it('tilt is clamped to −90..90', () => {
    const s = stroke([{ x: 0, y: 0, pressure: 0.5, tiltX: -120, tiltY: 95.4, t: 0 }], 1);
    const [d] = decodeInk(encodeInk([s]));
    expect([d!.points[0]!.tiltX, d!.points[0]!.tiltY]).toEqual([-90, 90]);
  });

  it('large pauses dt (hours) and fractional timestamps without drift', () => {
    const pts: InkPoint[] = [
      { x: 0, y: 0, pressure: 0.5, t: 0 },
      { x: 1, y: 1, pressure: 0.5, t: 3_600_000 * 5 + 0.4 },
      { x: 2, y: 2, pressure: 0.5, t: 3_600_000 * 5 + 0.8 },
      { x: 3, y: 3, pressure: 0.5, t: 2 ** 40 },
    ];
    const [d] = decodeInk(encodeInk([stroke(pts, 1)]));
    expect(d!.points.map((p) => p.t)).toEqual([0, 18_000_000, 18_000_001, 2 ** 40]);
  });

  it('several strokes and an empty file', () => {
    const strokes = [drawnStroke(8, 2, 20, 1, 1), drawnStroke(9, 50, 20, -3, 7), stroke([{ x: 9, y: 9, pressure: 1, t: 0 }], 0.5)];
    const back = decodeInk(encodeInk(strokes));
    expect(back).toHaveLength(3);
    back.forEach((d, i) => expect(maxDevSteps(strokes[i]!, d)).toBeLessThanOrEqual(0.5));
    expect(decodeInk(encodeInk([]))).toEqual([]);
  });

  it('reader ignores unknown flag bits and accepts non-minimal varints (as documented)', () => {
    const one = stroke([{ x: 1, y: 2, pressure: 0.5, t: 0 }], 1);
    const bytes = encodeInk([one]);
    const flagged = bytes.slice();
    flagged[7] = 0x02; // flags of the first stroke: unknown bit 1 set, bit 0 (tilt) off
    expect(decodeInk(flagged)).toEqual(decodeInk(bytes));
    // count "01" re-encoded non-minimally as "81 00"
    const nonMinimal = new Uint8Array(bytes.length + 1);
    nonMinimal.set(bytes.subarray(0, 5));
    nonMinimal.set([0x81, 0x00], 5);
    nonMinimal.set(bytes.subarray(6), 7);
    expect(decodeInk(nonMinimal)).toEqual(decodeInk(bytes));
  });

  it('negative dt is clamped to 0 on write: decoded time never decreases', () => {
    const pts: InkPoint[] = [
      { x: 0, y: 0, pressure: 0.5, t: 0 },
      { x: 1, y: 0, pressure: 0.5, t: 10 },
      { x: 2, y: 0, pressure: 0.5, t: 7 },
      { x: 3, y: 0, pressure: 0.5, t: 12 },
    ];
    const [d] = decodeInk(encodeInk([stroke(pts, 1)]));
    expect(d!.points.map((p) => p.t)).toEqual([0, 10, 10, 12]);
  });

  it('rejects bad input', () => {
    expect(() => encodeInk([stroke([], 1)])).toThrow();
    expect(() => encodeInk([stroke([{ x: NaN, y: 0, pressure: 0, t: 0 }], 1)])).toThrow();
    expect(() => decodeInk(new Uint8Array([1, 2, 3, 4, 1, 0]))).toThrow(/magic/);
    expect(() => decodeInk(new Uint8Array([0x57, 0x49, 0x4e, 0x4b, 2, 0]))).toThrow(/version/);
    const ok = encodeInk([stroke([{ x: 0, y: 0, pressure: 0, t: 0 }], 1)]);
    expect(() => decodeInk(ok.subarray(0, ok.length - 1))).toThrow();
    const extra = new Uint8Array(ok.length + 1);
    extra.set(ok);
    expect(() => decodeInk(extra)).toThrow(/trailing/);
  });
});

describe('docs/ink-format.md example', () => {
  it('encoder produces exactly the documented bytes, and they decode back', () => {
    const m = /<!-- example-bytes -->\s*```hex\s*([\s\S]*?)```/.exec(inkFormatDoc);
    expect(m).not.toBeNull();
    const documented = m![1]!.trim().split(/\s+/).map((h) => parseInt(h, 16));
    expect(documented).toHaveLength(59);

    const example: Stroke = {
      tool: Tool.Pen,
      color: 0x1e5bd8ff,
      width: 2,
      quantStep: 0.25,
      points: [
        { x: 10, y: 20, pressure: 0.5, tiltX: 10, tiltY: -20, t: 0 },
        { x: 10.6, y: 19.9, pressure: 0.75, tiltX: 11, tiltY: -20, t: 8 },
        { x: 11, y: 19, pressure: 1.0, tiltX: 12, tiltY: -19, t: 16 },
      ],
    };
    expect([...encodeInk([example])]).toEqual(documented);

    const [d] = decodeInk(new Uint8Array(documented));
    expect(d!.points.map((p) => [p.x, p.y])).toEqual([
      [10, 20],
      [10.5, 20],
      [11, 19],
    ]);
    expect(d!.points.map((p) => Math.round(p.pressure * 255))).toEqual([128, 191, 255]);
  });
});
