// Step 1.3: resizing the strokes selected with the lasso by a corner handle of the selection frame (Р-6.7, Р-2.2):
// the target of a pen-down (a handle / inside / outside) in screen px at any depth, the scaling about the opposite
// corner (free: the axes are independent), the width and quantStep, no mirroring and a minimum size, a selection that
// is a straight line, one history step per drag with an exact undo and redo, the selection and the clipboard after
// the resize, saving and loading, and the unchanged size of the block.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LassoTool } from '../src/app/lassoTool';
import type { PenHost } from '../src/app/penTools';
import { decodeInk, encodeInk } from '../src/ink/codec';
import { MIN_RESIZE_PX, lassoSelect, oppositeCorner, pointsBBox, resizeScales, scaleSelected, strokesBBox, type Corner, type ResizeShape } from '../src/ink/lasso';
import { chooseQuantStep, scaleQuantStep, scaleStroke, type Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { STROKE_KIND } from '../src/model/canvasItems';
import { canvasItemsEntry, decodeItems } from '../src/model/clipboard';
import { History, type CanvasEdit } from '../src/model/history';
import { Page } from '../src/model/page';
import type { Camera, Rect, Vec } from '../src/view/camera';
import { LASSO_PAD_PX, MIN_FRAME_PX, frameTarget, lassoFrame, lassoHandles } from '../src/view/lassoFrame';
import { HANDLE_HIT_PX } from '../src/view/selection';

const pt = (x: number, y: number): InputPoint => ({ x, y, pressure: 0.5, t: 0, pointerType: 'pen' });

/**
 * A stroke whose points are given in px of the screen at depth `depth` (local = px / depth): the same picture on the
 * screen at every depth. Every field is set: tilt, time, pressure, colour.
 */
function ink(pts: [number, number][], depth: number, o: { width?: number; color?: number; tilt?: boolean } = {}): Stroke {
  return {
    tool: 0,
    color: o.color ?? 0x2f7df6ff,
    width: Math.fround((o.width ?? 2) / depth),
    quantStep: chooseQuantStep(depth),
    points: pts.map(([x, y], i) => ({
      x: x / depth,
      y: y / depth,
      pressure: (40 + i * 30) / 255,
      ...(o.tilt === false ? {} : { tiltX: 10 + i, tiltY: -20 - i }),
      t: i * 8,
    })),
  };
}

/** Two strokes, 2 px thick: the points are 100…180 × 100…200 px from the origin of the canvas on the screen. */
const SHAPE_A: [number, number][] = [[100, 100], [140, 120], [180, 100]];
const SHAPE_B: [number, number][] = [[120, 160], [160, 200]];
/** The selection rectangle on the screen, px from the origin of the canvas (the points ± half the width, 1 px). */
const BOX = { x0: 99, y0: 99, x1: 181, y1: 201 };
const W_PX = BOX.x1 - BOX.x0; // 82
const H_PX = BOX.y1 - BOX.y0; // 102

const ORIGIN: Vec = { x: 0, y: 64 }; // local (0, 0) on the screen
const work: Rect = { x: 0, y: 64, w: 1400, h: 900 };

function rig(depth = 1) {
  let t = 1000;
  let n = 0;
  const page = new Page({ pageId: 'p1', projectId: 'pr', title: 't' }, () => (t += 1), () => `id${n++}`);
  const a = page.addCanvas({ x: 100, y: 100, w: 640, h: 420 })!;
  const other = page.addCanvas({ x: 900, y: 100, w: 640, h: 420 })!;
  const A = ink(SHAPE_A, depth);
  const B = ink(SHAPE_B, depth, { tilt: false, color: 0xd62d2dff });
  const C = ink([[600, 400], [640, 420]], depth); // not selected
  a.setStrokes([A, B, C]);
  const cam: Camera = { x: ORIGIN.x, y: ORIGIN.y, scale: depth };
  const hist = new History<CanvasEdit>();
  const log: { target: string; scope?: string }[] = [];
  const changed: string[] = [];
  const host: PenHost = {
    page,
    pageCam: { x: 0, y: 0, scale: 1 },
    ceilingText: '',
    record: (cmd, scope) => {
      if (!cmd) return;
      log.push({ target: cmd.target, scope: scope?.id });
      hist.push(cmd as CanvasEdit);
    },
    changed: (id) => void changed.push(id),
    drawFinished: () => {},
    redrawMain: () => {},
    toast: () => {},
  };
  const bar = { appendChild() {} } as unknown as HTMLElement;
  const lasso = new LassoTool(host, bar, undefined, () => work);
  lasso.select(a, [A, B]);
  /** Screen position of the handle `h` of the frame of the selection (px; the frame is 1 px thicker than the points on each side). */
  const handle = (h: Corner): Vec => ({
    x: ORIGIN.x + (h.endsWith('e') ? BOX.x1 : BOX.x0) + (h.endsWith('e') ? 1 : -1) * (LASSO_PAD_PX / 2),
    y: ORIGIN.y + (h.startsWith('s') ? BOX.y1 : BOX.y0) + (h.startsWith('s') ? 1 : -1) * (LASSO_PAD_PX / 2),
  });
  /** Pen down at `from`, moves to `to` in 10 steps, up. */
  const drag = (from: Vec, to: Vec) => {
    const g = lasso.down(pt(from.x, from.y), a, cam);
    for (let i = 1; i <= 10; i++) g.move([pt(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10)], []);
    g.up();
  };
  return { page, a, other, A, B, C, cam, hist, log, changed, lasso, handle, drag, depth };
}

beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
afterEach(() => vi.unstubAllGlobals());

/** The widths are float32, so the frame of the strokes differs from the nominal one by ~1e-8: compare to 1e-6 (the mistakes this catches are of a whole px / depth). */
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

// ---------- pure: the factors, the stroke ----------

describe('scaleStroke and scaleQuantStep', () => {
  const s = ink(SHAPE_A, 1);

  it('every point is scaled about the fixed point; pressure, tilt, time, tool and colour stay', () => {
    const t = scaleStroke(s, 10, 20, 2, 0.5);
    s.points.forEach((p, i) => {
      const q = t.points[i]!;
      expect(q.x).toBe(10 + (p.x - 10) * 2);
      expect(q.y).toBe(20 + (p.y - 20) * 0.5);
      expect({ pressure: q.pressure, tiltX: q.tiltX, tiltY: q.tiltY, t: q.t }).toEqual({ pressure: p.pressure, tiltX: p.tiltX, tiltY: p.tiltY, t: p.t });
    });
    expect(t.tool).toBe(s.tool);
    expect(t.color).toBe(s.color);
    expect(s.points[0]!.x).toBe(100); // the source is not touched
  });

  it('the width is multiplied by sqrt(sx·sy), float32-exact', () => {
    expect(scaleStroke(s, 0, 0, 2, 2).width).toBe(4);
    expect(scaleStroke(s, 0, 0, 4, 1).width).toBe(4); // moderate for a stretch along one axis: 2 · √4
    expect(scaleStroke(s, 0, 0, 3, 0.5).width).toBe(Math.fround(2 * Math.sqrt(1.5)));
    expect(Math.fround(scaleStroke(s, 0, 0, 3, 0.5).width)).toBe(scaleStroke(s, 0, 0, 3, 0.5).width);
  });

  it('quantStep: the largest power of two not above step · min(sx, sy)', () => {
    expect(scaleStroke(s, 0, 0, 0.5, 0.8).quantStep).toBe(s.quantStep / 2);
    expect(scaleStroke(s, 0, 0, 0.8, 0.5).quantStep).toBe(s.quantStep / 2);
    expect(scaleStroke(s, 0, 0, 0.6, 1.2).quantStep).toBe(s.quantStep / 2); // 0.6 → not a power of two → down
    expect(scaleStroke(s, 0, 0, 4, 4).quantStep).toBe(s.quantStep * 4);
    expect(scaleStroke(s, 0, 0, 1, 7).quantStep).toBe(s.quantStep);
    for (const k of [0.013, 0.3, 0.77, 1, 1.9, 2, 3.3, 1000]) {
      const q = scaleQuantStep(0.0625, k);
      expect(Math.abs(Math.log2(q) % 1)).toBe(0); // a power of two
      expect(q).toBeLessThanOrEqual(0.0625 * k * (1 + 1e-9));
      expect(q * 2).toBeGreaterThan(0.0625 * k);
    }
  });

  it('the codec takes the new values: positive, finite, and the round trip stays within half a step', () => {
    const t = scaleStroke(s, 99, 99, 0.37, 0.6);
    expect(t.quantStep).toBeGreaterThan(0);
    expect(Number.isFinite(t.quantStep)).toBe(true);
    const back = decodeInk(encodeInk([t]))[0]!;
    expect(back.quantStep).toBe(t.quantStep);
    expect(back.width).toBe(t.width);
    t.points.forEach((p, i) => {
      expect(Math.abs(back.points[i]!.x - p.x)).toBeLessThanOrEqual(t.quantStep / 2 + 1e-12);
      expect(Math.abs(back.points[i]!.y - p.y)).toBeLessThanOrEqual(t.quantStep / 2 + 1e-12);
    });
  });

  it('scaleSelected: order kept, only the selected strokes change, and a factor of (1, 1) copies nothing', () => {
    const [x, y, z] = [ink(SHAPE_A, 1), ink(SHAPE_B, 1), ink([[1, 1]], 1)];
    const r = scaleSelected([x!, y!, z!], new Set([x!, z!]), 0, 0, 2, 3);
    expect(r.strokes[1]).toBe(y);
    expect(r.strokes[0]).not.toBe(x);
    expect(r.scaled).toEqual([r.strokes[0], r.strokes[2]]);
    const same = scaleSelected([x!, y!, z!], new Set([x!, z!]), 0, 0, 1, 1);
    expect(same.strokes).toEqual([x, y, z]);
    same.strokes.forEach((k, i) => expect(k).toBe([x, y, z][i]));
    expect(same.scaled).toEqual([x, z]);
  });
});

describe('resizeScales: the factors of a drag of a corner handle', () => {
  const box = { minX: 99, minY: 99, maxX: 181, maxY: 201 };
  const points = { minX: 100, minY: 100, maxX: 180, maxY: 200 };
  const shape = (handle: Corner, over: Partial<ResizeShape> = {}): ResizeShape => ({ handle, box, points, scale: 1, minBasePx: MIN_FRAME_PX, ...over });

  it('the moved corner follows the pen; free: the axes are independent', () => {
    expect(resizeScales(shape('se'), 82, 51)).toEqual({ sx: 2, sy: 1.5 });
    expect(resizeScales(shape('se'), -41, 0)).toEqual({ sx: 0.5, sy: 1 });
    expect(resizeScales(shape('nw'), -82, -51)).toEqual({ sx: 2, sy: 1.5 }); // outward is to the left and up
    expect(resizeScales(shape('ne'), 82, -51)).toEqual({ sx: 2, sy: 1.5 });
    expect(resizeScales(shape('sw'), -82, 51)).toEqual({ sx: 2, sy: 1.5 });
  });

  it('the opposite corner is the fixed point', () => {
    expect(oppositeCorner('se', box)).toEqual({ x: 99, y: 99 });
    expect(oppositeCorner('nw', box)).toEqual({ x: 181, y: 201 });
    expect(oppositeCorner('ne', box)).toEqual({ x: 99, y: 201 });
    expect(oppositeCorner('sw', box)).toEqual({ x: 181, y: 99 });
  });

  it('never mirrored: the factor stops at MIN_RESIZE_PX of the screen size', () => {
    const f = resizeScales(shape('se'), -5000, -5000);
    expect(f.sx).toBe(MIN_RESIZE_PX / 82);
    expect(f.sy).toBe(MIN_RESIZE_PX / 102);
    expect(f.sx).toBeGreaterThan(0);
  });

  it('the minimum is in screen px: the same factor at any depth', () => {
    const deep = shape('se', { scale: 12, box: { minX: 99 / 12, minY: 99 / 12, maxX: 181 / 12, maxY: 201 / 12 } });
    expect(resizeScales(deep, -5000, -5000).sx).toBeCloseTo(MIN_RESIZE_PX / 82, 12);
    expect(MIN_RESIZE_PX).toBe(8);
  });

  it('a selection that is already smaller than the minimum cannot shrink, only grow', () => {
    const small = shape('se', { box: { minX: 0, minY: 0, maxX: 3, maxY: 3 }, points: { minX: 1, minY: 1, maxX: 2, maxY: 2 } });
    expect(resizeScales(small, -100, -100)).toEqual({ sx: 1, sy: 1 });
    expect(resizeScales(small, 28, 14).sx).toBe(2); // measured against the 28 px frame that is drawn
    expect(resizeScales(small, 28, 14).sy).toBe(1.5);
  });

  it('a zero extent on an axis (a straight line) is not scaled along that axis', () => {
    const vertical = shape('se', { points: { minX: 150, minY: 100, maxX: 150, maxY: 200 } });
    expect(resizeScales(vertical, 82, 51)).toEqual({ sx: 1, sy: 1.5 });
    const horizontal = shape('se', { points: { minX: 100, minY: 150, maxX: 180, maxY: 150 } });
    expect(resizeScales(horizontal, 82, 51)).toEqual({ sx: 2, sy: 1 });
  });

  it('pointsBBox is the points alone, strokesBBox adds the half width', () => {
    const s = ink(SHAPE_A, 1);
    expect(pointsBBox([s])).toEqual({ minX: 100, minY: 100, maxX: 180, maxY: 120 });
    expect(strokesBBox([s])).toEqual({ minX: 99, minY: 99, maxX: 181, maxY: 121 });
    expect(pointsBBox([])).toBeNull();
  });
});

// ---------- the target of a pen-down ----------

describe('the target of a pen-down on the frame', () => {
  const r: Rect = { x: 99, y: 163, w: 82, h: 102 };

  it('four corner handles at the corners of the drawn frame; none on the sides', () => {
    const hs = lassoHandles(r);
    expect(hs.map((h) => h.handle)).toEqual(['nw', 'ne', 'se', 'sw']);
    expect(hs.find((h) => h.handle === 'se')).toMatchObject({ x: 185, y: 269 });
    expect(hs.find((h) => h.handle === 'nw')).toMatchObject({ x: 95, y: 159 });
    expect(frameTarget({ x: 140, y: 159 }, r)).toEqual({ kind: 'inside' }); // the middle of the top side
    expect(frameTarget({ x: 95, y: 214 }, r)).toEqual({ kind: 'inside' }); // the middle of the left side
  });

  it('the zone of a handle is HANDLE_HIT_PX screen px', () => {
    expect(HANDLE_HIT_PX).toBeGreaterThanOrEqual(22);
    expect(frameTarget({ x: 185 + HANDLE_HIT_PX, y: 269 }, r)).toEqual({ kind: 'handle', handle: 'se' });
    expect(frameTarget({ x: 185 + HANDLE_HIT_PX + 1, y: 269 }, r)).toEqual({ kind: 'outside' });
    expect(frameTarget({ x: 185 + 15, y: 269 + 15 }, r)).toEqual({ kind: 'handle', handle: 'se' }); // 21.2 px
    expect(frameTarget({ x: 95 - 10, y: 159 + 10 }, r)).toEqual({ kind: 'handle', handle: 'nw' });
    expect(frameTarget({ x: 185, y: 159 }, r)).toEqual({ kind: 'handle', handle: 'ne' });
    expect(frameTarget({ x: 95, y: 269 }, r)).toEqual({ kind: 'handle', handle: 'sw' });
  });

  it('inside the frame (and the margin of LASSO_PAD_PX) away from the handles: move; beyond: outside', () => {
    expect(frameTarget({ x: 140, y: 214 }, r)).toEqual({ kind: 'inside' });
    expect(frameTarget({ x: 99 - LASSO_PAD_PX, y: 214 }, r)).toEqual({ kind: 'inside' });
    expect(frameTarget({ x: 99 - LASSO_PAD_PX - 1, y: 214 }, r)).toEqual({ kind: 'outside' });
    expect(frameTarget({ x: 140, y: 400 }, r)).toEqual({ kind: 'outside' });
  });

  it('the nearest handle wins; the middle of a tiny frame (28 px) stays a place to grab for moving', () => {
    const tiny: Rect = { x: 500, y: 300, w: MIN_FRAME_PX, h: MIN_FRAME_PX };
    expect(frameTarget({ x: 500 + 28 + 4 - 3, y: 300 - 4 + 2 }, tiny)).toEqual({ kind: 'handle', handle: 'ne' });
    expect(frameTarget({ x: 514, y: 314 }, tiny)).toEqual({ kind: 'inside' });
    expect(frameTarget({ x: 514 + 7, y: 314 }, tiny)).toEqual({ kind: 'inside' });
  });
});

// ---------- the gesture ----------

for (const depth of [1, 12]) {
  describe(`the lasso tool at ×${depth}`, () => {
    it('a pen-down on a handle resizes, inside the frame moves, outside starts a new lasso', () => {
      // On a handle: the strokes get thicker, the frame gets bigger.
      let r = rig(depth);
      const w0 = r.A.width;
      const se = r.handle('se');
      r.drag({ x: se.x + 14, y: se.y + 14 }, { x: se.x + 14 + 82, y: se.y + 14 + 102 }); // 14 px from the handle in each axis: 19.8 px
      expect(r.a.strokes[0]!.width).toBeCloseTo(w0 * 2, 6);
      expect(r.log).toHaveLength(1);
      // Inside: moved, the width stays.
      r = rig(depth);
      r.drag({ x: ORIGIN.x + 140, y: ORIGIN.y + 150 }, { x: ORIGIN.x + 240, y: ORIGIN.y + 150 });
      expect(r.a.strokes[0]!.width).toBe(w0);
      near(r.a.strokes[0]!.points[0]!.x, (100 + 100) / depth);
      // Outside: a new lasso, the selection is gone at once.
      r = rig(depth);
      const g = r.lasso.down(pt(se.x + HANDLE_HIT_PX + 5, se.y), r.a, r.cam);
      expect(r.lasso.active).toBe(false);
      g.up();
      expect(r.log).toHaveLength(0);
    });

    it('the zone of a handle is the same in screen px at any depth: 20 px from the corner takes it, 23 px does not', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.lasso.down(pt(se.x + 20, se.y), r.a, r.cam); // on the handle
      expect(r.lasso.active).toBe(true);
      const g = r.lasso.down(pt(se.x + 23, se.y), r.a, r.cam);
      expect(r.lasso.active).toBe(false); // outside: a new lasso
      g.up();
    });

    for (const h of ['nw', 'ne', 'se', 'sw'] as const) {
      it(`handle ${h}: the opposite corner stays, the scale is free (sx ≠ sy), the rest of the stroke is untouched`, () => {
        const r = rig(depth);
        const here = r.handle(h);
        const east = h.endsWith('e');
        const south = h.startsWith('s');
        // sx = 2 (82 px outward), sy = 0.5 (51 px inward).
        r.drag(here, { x: here.x + (east ? 1 : -1) * W_PX, y: here.y + (south ? -1 : 1) * (H_PX / 2) });
        expect(r.log).toHaveLength(1);
        const ax = (east ? BOX.x0 : BOX.x1) / depth;
        const ay = (south ? BOX.y0 : BOX.y1) / depth;
        const [A, B, C] = r.a.strokes;
        [r.A, r.B].forEach((s0, k) => {
          const s = [A, B][k]!;
          s0.points.forEach((p, i) => {
            const q = s!.points[i]!;
            near(q.x, ax + (p.x - ax) * 2);
            near(q.y, ay + (p.y - ay) * 0.5);
            expect({ pressure: q.pressure, tiltX: q.tiltX, tiltY: q.tiltY, t: q.t }).toEqual({ pressure: p.pressure, tiltX: p.tiltX, tiltY: p.tiltY, t: p.t });
          });
          expect(s!.color).toBe(s0.color);
          expect(s!.tool).toBe(s0.tool);
          expect(s!.width).toBe(Math.fround(s0.width * Math.sqrt(2 * 0.5))); // × 1
          expect(s!.quantStep).toBe(s0.quantStep / 2); // min(2, 0.5) = 0.5
        });
        expect(C).toBe(r.C);
      });
    }

    it('the width is multiplied by sqrt(sx·sy) and quantStep by min(sx, sy)', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.drag(se, { x: se.x + W_PX, y: se.y + H_PX / 2 }); // sx = 2, sy = 1.5
      for (const [i, s0] of [r.A, r.B].entries()) {
        expect(r.a.strokes[i]!.width).toBe(Math.fround(s0.width * Math.sqrt(3)));
        expect(r.a.strokes[i]!.quantStep).toBe(s0.quantStep * 1); // min = 1.5 → the power of two below: ×1
      }
      const r2 = rig(depth);
      const se2 = r2.handle('se');
      r2.drag(se2, { x: se2.x + 3 * W_PX, y: se2.y + 3 * H_PX }); // ×4 in both: the width ×4, the step ×4
      expect(r2.a.strokes[0]!.width).toBe(Math.fround(r2.A.width * 4));
      expect(r2.a.strokes[0]!.quantStep).toBe(r2.A.quantStep * 4);
      const r3 = rig(depth);
      const se3 = r3.handle('se');
      r3.drag(se3, { x: se3.x - W_PX / 2, y: se3.y - H_PX / 2 }); // ×0.5
      expect(r3.a.strokes[0]!.width).toBe(Math.fround(r3.A.width * 0.5));
      expect(r3.a.strokes[0]!.quantStep).toBe(r3.A.quantStep / 2);
    });

    it('the handle cannot be dragged through the opposite corner: no mirroring, the minimum is 8 screen px', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.drag(se, { x: se.x - 600, y: se.y - 700 }); // far past the opposite corner
      const anchorX = BOX.x0 / depth;
      const anchorY = BOX.y0 / depth;
      for (const s of r.a.strokes.slice(0, 2)) {
        for (const p of s.points) {
          expect(p.x).toBeGreaterThanOrEqual(anchorX);
          expect(p.y).toBeGreaterThanOrEqual(anchorY);
        }
      }
      // The factor is exactly the minimum: the extent of the points is 80 px · 8 / 82.
      const xs = r.a.strokes.slice(0, 2).flatMap((s) => s.points.map((p) => p.x));
      near((Math.max(...xs) - Math.min(...xs)) * depth, (80 * MIN_RESIZE_PX) / W_PX);
      const box = strokesBBox(r.a.strokes.slice(0, 2))!;
      expect((box.maxX - box.minX) * depth).toBeGreaterThan(MIN_RESIZE_PX - 1); // the frame includes the (thinner) strokes: about 8 px
      expect((box.maxX - box.minX) * depth).toBeLessThan(MIN_RESIZE_PX + 1);
      expect(r.log).toHaveLength(1);
    });

    it('a vertical line: the width of the selection is zero, so x is not scaled; y is', () => {
      const r = rig(depth);
      const line = ink([[150, 100], [150, 150], [150, 200]], depth);
      r.a.setStrokes([line]);
      r.lasso.select(r.a, [line]);
      // Frame: x 149…151 (a tiny width → drawn 28 px wide), y 99…201. The handle 'se' of the DRAWN frame.
      const box = { x: ORIGIN.x + 149, y: ORIGIN.y + 99, w: 2, h: 102 };
      const f = lassoFrame(box, work);
      const hs = lassoHandles(f).find((h) => h.handle === 'se')!;
      r.drag({ x: hs.x, y: hs.y }, { x: hs.x + 60, y: hs.y + 51 }); // sy = 1.5; the pen also went 60 px to the right
      const s = r.a.strokes[0]!;
      expect(r.log).toHaveLength(1);
      for (const p of s.points) near(p.x, 150 / depth); // still on the same vertical line, the x unchanged
      near(s.points[2]!.y, (99 + (200 - 99) * 1.5) / depth);
      expect(s.width).toBe(Math.fround(line.width * Math.sqrt(1.5)));
    });

    it('a horizontal line: y is not scaled; x is', () => {
      const r = rig(depth);
      const line = ink([[100, 150], [140, 150], [180, 150]], depth);
      r.a.setStrokes([line]);
      r.lasso.select(r.a, [line]);
      const box = { x: ORIGIN.x + 99, y: ORIGIN.y + 149, w: 82, h: 2 };
      const hs = lassoHandles(lassoFrame(box, work)).find((h) => h.handle === 'se')!;
      r.drag({ x: hs.x, y: hs.y }, { x: hs.x + 82, y: hs.y + 40 });
      const s = r.a.strokes[0]!;
      for (const p of s.points) near(p.y, 150 / depth);
      near(s.points[2]!.x, (99 + (180 - 99) * 2) / depth);
    });

    it('the whole drag is ONE history step; undo gives back the very same strokes, redo the same result', () => {
      const r = rig(depth);
      const before = r.a.strokes.slice();
      const se = r.handle('se');
      r.drag(se, { x: se.x + 90, y: se.y + 30 });
      expect(r.log).toEqual([{ target: r.a.id, scope: r.a.id }]); // 10 move events, one record, in the history of this block
      const after = r.a.strokes.slice();
      expect(after[0]).not.toBe(before[0]);
      expect(r.hist.sizes).toEqual({ undo: 1, redo: 0 });
      r.hist.undo();
      expect(r.a.strokes).toHaveLength(3);
      r.a.strokes.forEach((s, i) => expect(s).toBe(before[i])); // the same objects: the coordinates, the width and quantStep are exact
      expect(r.a.strokes).toEqual(before);
      r.hist.redo();
      expect(r.a.strokes).toEqual(after);
      r.a.strokes.forEach((s, i) => expect(s).toBe(after[i]));
      r.hist.undo();
      expect(r.a.strokes).toEqual(before);
    });

    it('the pen moves on and back: the result follows the pen (from the strokes at pen-down, no drift); back to the start is no change at all', () => {
      const r = rig(depth);
      const before = r.a.strokes.slice();
      const se = r.handle('se');
      const g = r.lasso.down(pt(se.x, se.y), r.a, r.cam);
      for (let i = 0; i < 50; i++) g.move([pt(se.x + 40 + (i % 7) * 9, se.y + 25 + (i % 5) * 6)], []);
      g.move([pt(se.x + 82, se.y + 51)], []);
      near(r.a.strokes[0]!.points[2]!.x, (BOX.x0 + (180 - BOX.x0) * 2) / depth); // exactly as with one move
      g.move([pt(se.x, se.y + 5)], []); // within the slop but already started
      g.move([pt(se.x, se.y)], []);
      g.up();
      expect(r.log).toHaveLength(0); // the factors are (1, 1): nothing to record
      r.a.strokes.forEach((s, i) => expect(s).toBe(before[i]));
    });

    it('a touch of the handle without moving changes nothing and writes nothing', () => {
      const r = rig(depth);
      const before = r.a.strokes.slice();
      const se = r.handle('se');
      const g = r.lasso.down(pt(se.x, se.y), r.a, r.cam);
      g.move([pt(se.x + 2, se.y + 1)], []); // under MOVE_SLOP_PX
      g.up();
      expect(r.log).toHaveLength(0);
      expect(r.changed).toHaveLength(0);
      expect(r.hist.sizes).toEqual({ undo: 0, redo: 0 });
      r.a.strokes.forEach((s, i) => expect(s).toBe(before[i]));
      expect(r.lasso.active).toBe(true);
    });

    it('during the drag the strokes are live: the block is told on every move', () => {
      const r = rig(depth);
      const se = r.handle('se');
      const g = r.lasso.down(pt(se.x, se.y), r.a, r.cam);
      g.move([pt(se.x + 30, se.y + 30)], []);
      expect(r.changed).toEqual([r.a.id]);
      expect(r.a.strokes[0]!.width).toBeGreaterThan(r.A.width);
      g.move([pt(se.x + 60, se.y + 60)], []);
      expect(r.changed).toHaveLength(2);
      expect(r.log).toHaveLength(0); // the record is at pen up
      g.up();
      expect(r.log).toHaveLength(1);
    });

    it('after the resize the selection stays (the same strokes, a new frame) and the panel works with the changed strokes', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.drag(se, { x: se.x + 82, y: se.y + 102 });
      expect(r.lasso.active).toBe(true);
      const sel = r.lasso.selection!;
      expect(sel.obj).toBe(r.a);
      expect(sel.strokes).toEqual([r.a.strokes[0], r.a.strokes[1]]);
      expect(sel.strokes[0]).not.toBe(r.A);
      // The frame is the new rectangle of the strokes: about twice as big, the fixed corner in place.
      const nb = strokesBBox(sel.strokes)!;
      near(nb.minX * depth, 99); // the fixed corner stays: the first point is at 99 + 2, the half width is 2 now
      near((nb.maxX - nb.minX) * depth, 80 * 2 + 2 * 2);
      // Delete takes the changed strokes: one more step.
      r.lasso.deleteSelected();
      expect(r.a.strokes).toEqual([r.C]);
      expect(r.log).toHaveLength(2);
      r.hist.undo();
      expect(r.a.strokes).toHaveLength(3);
      expect(r.a.strokes[0]!.width).toBeCloseTo(r.A.width * 2, 6);
    });

    it('after the resize the selection can be moved and resized once more (each a step of its own)', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.drag(se, { x: se.x + 82, y: se.y + 102 });
      r.drag({ x: ORIGIN.x + 200, y: ORIGIN.y + 300 }, { x: ORIGIN.x + 250, y: ORIGIN.y + 300 }); // inside the new frame: move
      expect(r.log).toHaveLength(2);
      near(r.a.strokes[0]!.points[0]!.x, (BOX.x0 + 1 * (100 - BOX.x0) * 2 + 50) / depth);
      const sel = r.lasso.selection!;
      const b = strokesBBox(sel.strokes)!;
      const f = lassoFrame({ x: ORIGIN.x + b.minX * depth, y: ORIGIN.y + b.minY * depth, w: (b.maxX - b.minX) * depth, h: (b.maxY - b.minY) * depth }, work);
      const nw = lassoHandles(f).find((h) => h.handle === 'nw')!;
      r.drag(nw, { x: nw.x + 20, y: nw.y + 10 }); // shrink from the top-left corner
      expect(r.log).toHaveLength(3);
      r.hist.undo();
      r.hist.undo();
      r.hist.undo();
      expect(r.a.strokes).toEqual([r.A, r.B, r.C]);
    });

    it('the clipboard (10.2) takes the new sizes without loss; saving and loading give the same strokes', () => {
      const r = rig(depth);
      const se = r.handle('se');
      r.drag(se, { x: se.x - 40, y: se.y + 51 }); // sx < 1, sy = 1.5
      const picked = r.lasso.selection!.strokes;
      const entry = canvasItemsEntry([{ kind: STROKE_KIND, items: picked }], 'p1', r.a.id, 1)!;
      expect(entry).not.toBeNull();
      const back = decodeItems(entry)![0]!.items as Stroke[];
      const f = entry.from;
      picked.forEach((s, i) => {
        const c = back[i]!;
        expect(c.width).toBe(s.width);
        expect(c.quantStep).toBe(s.quantStep);
        expect(c.color).toBe(s.color);
        s.points.forEach((p, k) => {
          expect(Math.abs(c.points[k]!.x + f.x - p.x)).toBeLessThanOrEqual(s.quantStep / 2 + 1e-9);
          expect(Math.abs(c.points[k]!.y + f.y - p.y)).toBeLessThanOrEqual(s.quantStep / 2 + 1e-9);
          expect(c.points[k]!.t).toBe(p.t);
        });
      });
      // The canvas itself: encode, decode, the same strokes (within half a step), the same quantStep and width.
      const loaded = decodeInk(r.a.encode());
      expect(loaded).toHaveLength(3);
      r.a.strokes.forEach((s, i) => {
        expect(loaded[i]!.quantStep).toBe(s.quantStep);
        expect(loaded[i]!.width).toBe(s.width);
        expect(loaded[i]!.points).toHaveLength(s.points.length);
        s.points.forEach((p, k) => {
          expect(Math.abs(loaded[i]!.points[k]!.x - p.x)).toBeLessThanOrEqual(s.quantStep / 2 + 1e-9);
          expect(Math.abs(loaded[i]!.points[k]!.y - p.y)).toBeLessThanOrEqual(s.quantStep / 2 + 1e-9);
        });
      });
      // The second round trip is exact: what was loaded is already on the grid.
      expect(decodeInk(encodeInk(loaded))).toEqual(loaded);
    });

    it('the size of the block and the other blocks do not change; the lasso still selects by the rule', () => {
      const r = rig(depth);
      const bounds = { ...r.a.bounds };
      const otherBounds = { ...r.other.bounds };
      const se = r.handle('se');
      r.drag(se, { x: se.x + 400, y: se.y + 300 });
      expect(r.a.bounds).toEqual(bounds);
      expect(r.other.bounds).toEqual(otherBounds);
      expect(r.page.annotations.strokes).toHaveLength(0);
      r.hist.undo();
      expect(r.a.bounds).toEqual(bounds);
      // The rule of the lasso is the same on the changed strokes.
      const poly = [{ x: -1e6, y: -1e6 }, { x: 1e6, y: -1e6 }, { x: 1e6, y: 1e6 }, { x: -1e6, y: 1e6 }];
      expect(lassoSelect(r.a.strokes, poly)).toHaveLength(3);
    });

    it('a pen-down on a handle of a selection of ANOTHER canvas does not resize', () => {
      const r = rig(depth);
      const se = r.handle('se');
      const g = r.lasso.down(pt(se.x, se.y), r.other, r.cam);
      expect(r.lasso.active).toBe(false);
      g.up();
      expect(r.log).toHaveLength(0);
    });
  });
}

describe('the frame of a tiny and of a huge selection (10.2) has handles that can be grabbed', () => {
  it('a tiny selection at ×10000: a 28 px frame, the handles on its corners, 20 px from a handle still resizes', () => {
    const depth = 10_000;
    const r = rig(depth);
    const dot = ink([[100, 100], [100.4, 100.2]], depth, { width: 0.2 }); // under a pixel
    r.a.setStrokes([dot]);
    r.lasso.select(r.a, [dot]);
    const b = strokesBBox([dot])!;
    const screen = { x: ORIGIN.x + b.minX * depth, y: ORIGIN.y + b.minY * depth, w: (b.maxX - b.minX) * depth, h: (b.maxY - b.minY) * depth };
    expect(screen.w).toBeLessThan(2);
    const f = lassoFrame(screen, work);
    expect(f.w).toBe(MIN_FRAME_PX);
    const se = lassoHandles(f).find((h) => h.handle === 'se')!;
    expect(se.x - f.x).toBeCloseTo(MIN_FRAME_PX + LASSO_PAD_PX / 2, 9);
    // 20 px from the handle (towards the outside): resize; the pen travelled 28 px (the size of the frame that is drawn) → ×2.
    r.drag({ x: se.x + 20, y: se.y }, { x: se.x + 20 + 28, y: se.y });
    expect(r.log).toHaveLength(1);
    const s = r.a.strokes[0]!;
    near((s.points[1]!.x - s.points[0]!.x) * depth, 0.4 * 2); // sx = 2 on a true size under 1 px
    expect(s.width).toBe(Math.fround(dot.width * Math.sqrt(2 * 1))); // sy: the points have an extent, but the pen did not move vertically → 1
    // The middle of the tiny frame moves it.
    const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    const before = r.a.strokes[0]!.points[0]!.x;
    r.drag(c, { x: c.x + 10, y: c.y });
    near(r.a.strokes[0]!.points[0]!.x, before + 10 / depth);
    expect(r.a.strokes[0]!.width).toBe(s.width);
  });

  it('a huge selection (wider than the screen): the handles are on the visible frame; the pen travel is the travel of the corner', () => {
    const depth = 1;
    const r = rig(depth);
    const big = ink([[-4000, 100], [5000, 400]], depth);
    r.a.setStrokes([big]);
    r.lasso.select(r.a, [big]);
    const b = strokesBBox([big])!;
    const screen = { x: ORIGIN.x + b.minX, y: ORIGIN.y + b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
    const f = lassoFrame(screen, work);
    expect(f.x).toBeGreaterThan(0); // pulled inside the work area
    expect(f.w).toBeLessThan(screen.w);
    expect(f.x + f.w).toBeLessThanOrEqual(work.x + work.w);
    const ne = lassoHandles(f).find((h) => h.handle === 'ne')!;
    // The pen lands 10 px inside of the handle and pulls the corner left by 900 px: the true size is 9002 px
    // (the frame that is seen is cut to the screen, so the travel is measured against the true one) → ×(9002 − 900) / 9002;
    // the fixed point is the TRUE bottom-left corner, far off the screen.
    r.drag({ x: ne.x - 10, y: ne.y }, { x: ne.x - 10 - 900, y: ne.y });
    const s = r.a.strokes[0]!;
    const sx = (9002 - 900) / 9002;
    near(s.points[0]!.x, -4001 + (-4000 + 4001) * sx);
    near(s.points[1]!.x, -4001 + (5000 + 4001) * sx);
    near(s.points[1]!.y, 400); // sy = 1: the pen did not go up or down
    expect(r.log).toHaveLength(1);
  });
});
