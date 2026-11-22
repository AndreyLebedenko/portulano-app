// Step 2.1: focus over the whole work area (Р-6.6, Р-6.7). The canvas is drawn and
// edited on the whole screen between the bars, the block window stays visible, the
// page around is not drawn in focus, the page keeps clipping blocks to their window.

import { describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { CanvasObject } from '../src/model/canvasObject';
import { Page } from '../src/model/page';
import { CONSUMED, type PenGesture, type PenHost } from '../src/app/penTools';
import { FOCUS_DIM_ALPHA, acceptsPen, drawFinishedInWindow, drawFocusLayer, focusGeometry, focusPenGesture } from '../src/app/focusView';
import { renderPage, type PageFrame } from '../src/app/pageView';
import { PreviewManager } from '../src/app/previews';
import { intersectRect, outlineOf, rectToScreen, visibleLocal } from '../src/app/render';
import { CANVAS_SCALE, IDENTITY, PAGE_SCALE, pan, toScreen, toWorld, zoomAround, type Camera, type Rect } from '../src/view/camera';
import { focusMotion, type Motion } from '../src/view/focusMotion';
import { focusFrame, workArea } from '../src/view/layout';

const W = 820;
const H = 1180;
const bars = { top: 64, bottom: 80 };
const BOUNDS: Rect = { x: 100, y: 50, w: 640, h: 420 };
const pageCam = focusFrame(BOUNDS, W, H, bars, 0.92, PAGE_SCALE);

const stroke = (pts: [number, number][], width = 2): Stroke => ({
  tool: 0,
  color: 0x1d1d1fff,
  width,
  quantStep: 1 / 16,
  points: pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 })),
});

const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });

/** Inner camera zoomed to `scale` around the centre of the block (as a pinch there would). */
function innerAt(scale: number): Camera {
  const c = { x: BOUNDS.w / 2, y: BOUNDS.h / 2 };
  return zoomAround(IDENTITY, c, c, scale, CANVAS_SCALE);
}

interface Call {
  name: string;
  args: unknown[];
  alpha: number;
  fill: unknown;
}

/** 2D context stub recording every call with its arguments, globalAlpha and fillStyle at that moment. */
function recCtx() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1, fillStyle: '#000' };
  const ctx = new Proxy(state, {
    get: (t, k) =>
      typeof k !== 'string'
        ? undefined
        : k in t
          ? t[k]
          : (...args: unknown[]) => void calls.push({ name: k, args, alpha: t.globalAlpha as number, fill: t.fillStyle }),
    set: (t, k, v) => ((t[k as string] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

/** Rectangles passed to rect() right before each clip() call. */
function clipRects(calls: Call[]): Rect[][] {
  const out: Rect[][] = [];
  let path: Rect[] = [];
  for (const c of calls) {
    if (c.name === 'beginPath') path = [];
    else if (c.name === 'rect') {
      const [x, y, w, h] = c.args as number[];
      path.push({ x: x!, y: y!, w: w!, h: h! });
    } else if (c.name === 'clip') out.push(path);
  }
  return out;
}

/** X of every moveTo (start of each drawn stroke outline). */
const moveXs = (calls: Call[]) => calls.filter((c) => c.name === 'moveTo').map((c) => c.args[0] as number);

function hostFor(page: Page): PenHost & { recorded: unknown[]; toasts: string[] } {
  const recorded: unknown[] = [];
  const toasts: string[] = [];
  return {
    page,
    pageCam,
    ceilingText: '',
    recorded,
    toasts,
    record: (cmd) => void recorded.push(cmd),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: (m) => void toasts.push(m),
  };
}

function setup() {
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => 1000, () => `id${n++}`);
  const b = page.addCanvas(BOUNDS)!;
  return { page, b };
}

describe('work area and block window on the screen', () => {
  it('the work area is the whole screen between the bars', () => {
    expect(workArea(W, H, bars)).toEqual({ x: 0, y: 64, w: W, h: H - 64 - 80 });
    expect(workArea(W, 100, { top: 64, bottom: 80 }).h).toBe(0);
  });

  for (const scale of [0.25, 1, 10]) {
    it(`×${scale}: the window is the block's local rectangle through the canvas camera (page × inner)`, () => {
      const inner = innerAt(scale);
      const g = focusGeometry(pageCam, BOUNDS, inner, W, H, bars);
      const page = rectToScreen(pageCam, BOUNDS); // the block on the page (framed between the bars)
      expect(g.work).toEqual(workArea(W, H, bars));
      expect(g.cam.scale).toBeCloseTo(pageCam.scale * scale, 12);
      // The window scales with the zoom around its centre (the pinch was there).
      expect(g.window.w).toBeCloseTo(page.w * scale, 9);
      expect(g.window.h).toBeCloseTo(page.h * scale, 9);
      expect(g.window.x + g.window.w / 2).toBeCloseTo(page.x + page.w / 2, 9);
      expect(g.window.y + g.window.h / 2).toBeCloseTo(page.y + page.h / 2, 9);
      // Through the window: exactly the local rectangle 0…w × 0…h (what the page shows).
      const inWin = visibleLocal(g.cam, g.window);
      expect(inWin.minX).toBeCloseTo(0, 9);
      expect(inWin.minY).toBeCloseTo(0, 9);
      expect(inWin.maxX).toBeCloseTo(BOUNDS.w, 9);
      expect(inWin.maxY).toBeCloseTo(BOUNDS.h, 9);
      // The work area shows the canvas across the whole screen between the bars.
      const all = visibleLocal(g.cam, g.work);
      expect(all.maxX - all.minX).toBeCloseTo(W / g.cam.scale, 6);
      expect(all.maxY - all.minY).toBeCloseTo((H - 144) / g.cam.scale, 6);
      if (scale <= 1) {
        expect(all.minX).toBeLessThan(0); // more of the canvas than the window: beyond the bounds
        expect(all.maxX).toBeGreaterThan(BOUNDS.w);
      } else {
        expect(all.minX).toBeGreaterThan(0); // deep zoom: only a part of the block is on the screen
        expect(all.maxX).toBeLessThan(BOUNDS.w);
      }
    });
  }

  it('after a pan the canvas and its window move with the fingers', () => {
    const inner0 = innerAt(10);
    const dx = 120;
    const dy = -45;
    const inner = pan(inner0, dx / pageCam.scale, dy / pageCam.scale); // as app.ts pans in focus
    const g0 = focusGeometry(pageCam, BOUNDS, inner0, W, H, bars);
    const g = focusGeometry(pageCam, BOUNDS, inner, W, H, bars);
    expect(g.work).toEqual(g0.work);
    expect(g.window.x - g0.window.x).toBeCloseTo(dx, 9); // the window moves with the canvas
    expect(g.window.y - g0.window.y).toBeCloseTo(dy, 9);
    expect(g.window.w).toBeCloseTo(g0.window.w, 9);
    const p = toScreen(g0.cam, { x: 3, y: 7 });
    const q = toScreen(g.cam, { x: 3, y: 7 });
    expect(q.x - p.x).toBeCloseTo(dx, 9);
    expect(q.y - p.y).toBeCloseTo(dy, 9);
  });
});

describe('pen, eraser and lasso on the whole work area', () => {
  const g = focusGeometry(pageCam, BOUNDS, IDENTITY, W, H, bars);
  // Left of the window, inside the work area.
  const outside = pt(g.window.x / 2, g.window.y + 30);

  it('accepts the pen outside the window but inside the work area; not under the bars', () => {
    expect(g.window.x).toBeGreaterThan(10); // the test point really is left of the window
    expect(acceptsPen(g, outside)).toBe(true);
    expect(acceptsPen(g, pt(W - 2, H - 81))).toBe(true);
    expect(acceptsPen(g, pt(400, 63))).toBe(false); // top bar
    expect(acceptsPen(g, pt(400, H - 79))).toBe(false); // bottom toolbar
  });

  const cases: [number, number][] = [
    [0.25, 0],
    [1, 0],
    [10, 4000],
  ];
  for (const [scale, shift] of cases) {
    it(`×${scale}${shift ? ' after a pan' : ''}: a pen stroke outside the window gets local coordinates outside the bounds`, () => {
      const { page, b } = setup();
      const host = hostFor(page);
      const i0 = innerAt(scale);
      const inner = { ...i0, x: i0.x + shift / pageCam.scale }; // the window pushed right by `shift` screen px
      const gz = focusGeometry(pageCam, BOUNDS, inner, W, H, bars);
      // Left of the window, inside the work area.
      const ax = Math.max(gz.work.x, gz.window.x) / 2;
      const ay = Math.min(Math.max(gz.window.y, gz.work.y) + 30, gz.work.y + gz.work.h - 20);
      const a = pt(ax, ay, 0);
      const c = pt(ax + 6, ay + 10, 8);
      expect(acceptsPen(gz, a)).toBe(true);
      expect(a.x).toBeLessThan(gz.window.x);
      const gest = focusPenGesture(host, { down: () => CONSUMED }, { focusTool: 'pen', focusColor: 0xff0000ff, focusWidth: 3 }, b, gz, [a]);
      expect(gest).not.toBeNull();
      gest!.move([c], []);
      gest!.up();
      expect(b.strokes).toHaveLength(1);
      const s = b.strokes[0]!.points;
      const expA = toWorld(gz.cam, a);
      const expC = toWorld(gz.cam, c);
      expect(s[0]!.x).toBeCloseTo(expA.x, 6);
      expect(s[0]!.y).toBeCloseTo(expA.y, 6);
      expect(s[s.length - 1]!.x).toBeCloseTo(expC.x, 6);
      expect(expA.x).toBeLessThan(0); // outside the bounds (local x < 0)
      expect(host.recorded).toHaveLength(1);
    });
  }

  it('pen outside the work area is ignored; a read-only block refuses with a toast', () => {
    const { page, b } = setup();
    const host = hostFor(page);
    const tools = { focusTool: 'pen' as const, focusColor: 0, focusWidth: 3 };
    expect(focusPenGesture(host, { down: () => CONSUMED }, tools, b, g, [pt(400, 10)])).toBeNull();
    const broken = new CanvasObject({ id: 'x', bounds: BOUNDS, z: 0, updatedAt: 0, broken: 'bad', encoded: new Uint8Array(3) });
    expect(focusPenGesture(host, { down: () => CONSUMED }, tools, broken, g, [outside])).toBe(CONSUMED);
    expect(host.toasts).toHaveLength(1);
  });

  it('the eraser outside the window erases a stroke that lies outside the bounds', () => {
    const { page, b } = setup();
    const l = toWorld(g.cam, outside);
    b.setStrokes([stroke([[l.x - 5, l.y], [l.x + 5, l.y]]), stroke([[100, 100], [110, 110]])]);
    const host = hostFor(page);
    const gest = focusPenGesture(host, { down: () => CONSUMED }, { focusTool: 'eraser', focusColor: 0, focusWidth: 3 }, b, g, [outside]);
    gest!.up();
    expect(b.strokes).toHaveLength(1);
    expect(b.strokes[0]!.points[0]!.x).toBe(100);
  });

  it('the lasso starts outside the window with the canvas camera', () => {
    const { page, b } = setup();
    const seen: { p: InputPoint; cam: Camera }[] = [];
    const marker: PenGesture = { ...CONSUMED };
    const gest = focusPenGesture(
      hostFor(page),
      { down: (p, _o, cam) => (seen.push({ p, cam }), marker) },
      { focusTool: 'lasso', focusColor: 0, focusWidth: 3 },
      b,
      g,
      [outside],
    );
    expect(gest).toBe(marker);
    expect(seen).toEqual([{ p: outside, cam: g.cam }]);
  });
});

describe('enter and exit animations: the focus layer fades with the camera', () => {
  const saved: Camera = { x: 10, y: 20, scale: 0.5 };
  const enter: Motion = { start: 0, dur: 350, fromPage: saved, toPage: pageCam, fromInner: IDENTITY, toInner: IDENTITY, fromMix: 0, toMix: 1 };

  it('enter: mix starts at 0 (no jump), grows monotonically, ends at 1 with the focus camera', () => {
    let prev = -1;
    for (let t = 0; t <= 350; t += 25) {
      const m = focusMotion(enter, t, W, H, BOUNDS);
      expect(m.mix).toBeGreaterThanOrEqual(prev);
      prev = m.mix;
      if (t === 0) {
        expect(m.mix).toBe(0);
        expect(m.page).toEqual(saved);
      }
    }
    const end = focusMotion(enter, 350, W, H, BOUNDS);
    expect(end).toEqual({ page: pageCam, inner: IDENTITY, mix: 1, done: true });
    const mid = focusMotion(enter, 175, W, H, BOUNDS).mix;
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
  });

  it('exit from deep zoom: mix goes 1 → 0, the page camera returns and the inner zoom resets', () => {
    const exit: Motion = { start: 1000, dur: 350, fromPage: pageCam, toPage: saved, fromInner: innerAt(10), toInner: IDENTITY, fromMix: 1, toMix: 0 };
    expect(focusMotion(exit, 1000, W, H, BOUNDS).mix).toBe(1);
    const mid = focusMotion(exit, 1175, W, H, BOUNDS);
    expect(mid.mix).toBeGreaterThan(0);
    expect(mid.mix).toBeLessThan(1);
    expect(mid.done).toBe(false);
    expect(focusMotion(exit, 2000, W, H, BOUNDS)).toEqual({ page: saved, inner: IDENTITY, mix: 0, done: true });
  });

  it('a crumb animation keeps the focus layer fully on', () => {
    const crumb: Motion = { start: 0, dur: 300, fromPage: pageCam, toPage: pageCam, fromInner: innerAt(10), toInner: IDENTITY, fromMix: 1, toMix: 1 };
    for (const t of [0, 100, 200, 300]) expect(focusMotion(crumb, t, W, H, BOUNDS).mix).toBe(1);
  });
});

describe('rendering: no clipping to the window in focus, clipping on the page', () => {
  function scene() {
    const { page, b } = setup();
    // One stroke inside the bounds, one left of them (drawn in focus, cut on the page).
    b.setStrokes([stroke([[100, 100], [140, 120]]), stroke([[-24, 100], [-14, 120]])]);
    const other = page.addCanvas({ x: 100, y: 500, w: 200, h: 100 })!;
    other.setStrokes([stroke([[10, 10], [20, 20]])]);
    page.annotations.setStrokes([stroke([[-80, 300], [-70, 310]])]);
    return { page, b, other };
  }

  const frame = (page: Page, b: CanvasObject, over: Partial<PageFrame>): PageFrame => ({
    page,
    pageCam,
    W,
    H,
    dpr: 1,
    vectorObj: b,
    inner: IDENTITY,
    mix: 1,
    bars,
    previews: new PreviewManager(),
    ...over,
  });

  it('in focus: strokes outside the window are drawn, nothing is clipped to the window, the page is not drawn', () => {
    const { page, b, other } = scene();
    // The other block is on the screen (the page around would be visible).
    const otherScreen = rectToScreen(pageCam, other.bounds);
    expect(otherScreen.y + otherScreen.h).toBeLessThan(H - 80);
    const otherRender = vi.spyOn(other, 'render');
    const annRender = vi.spyOn(page.annotations, 'render');
    const { ctx, calls } = recCtx();
    const r = renderPage(ctx, frame(page, b, {}), null);
    const win = rectToScreen(pageCam, BOUNDS);
    expect(r.focusStrokes).toBe(2);
    expect(Math.min(...moveXs(calls))).toBeLessThan(win.x); // the stroke left of the window is drawn
    for (const path of clipRects(calls)) expect(path).not.toContainEqual(win); // never clipped to the window
    expect(otherRender).not.toHaveBeenCalled();
    expect(annRender).not.toHaveBeenCalled();
    // Canvas background over the whole work area, light dimming outside the window.
    expect(calls).toContainEqual(expect.objectContaining({ name: 'fillRect', args: [0, 64, W, H - 144], fill: '#ffffff' }));
    const dim = calls.find((c) => c.name === 'fill' && c.args[0] === 'evenodd');
    expect(dim?.fill).toBe(`rgba(30, 35, 45, ${FOCUS_DIM_ALPHA})`);
  });

  it('on the page (exit animation finished): the block is clipped to its window and the page is drawn', () => {
    const { page, b, other } = scene();
    const otherRender = vi.spyOn(other, 'render');
    const { ctx, calls } = recCtx();
    const r = renderPage(ctx, frame(page, b, { mix: 0 }), null);
    const win = rectToScreen(pageCam, BOUNDS);
    expect(clipRects(calls)).toContainEqual([win]);
    expect(r.focusStrokes).toBe(1); // the stroke left of the bounds is not shown on the page
    expect(otherRender).toHaveBeenCalled();
  });

  it('half-way through the animation: the page is drawn, the focus layer outside the window at half opacity', () => {
    const { page, b, other } = scene();
    const otherRender = vi.spyOn(other, 'render');
    const { ctx, calls } = recCtx();
    renderPage(ctx, frame(page, b, { mix: 0.5 }), null);
    expect(otherRender).toHaveBeenCalled();
    const work = workArea(W, H, bars);
    const win = rectToScreen(pageCam, BOUNDS);
    expect(clipRects(calls)).toContainEqual([win]); // the block on the page, clipped
    expect(clipRects(calls)).toContainEqual([work]); // the focus layer over it, not clipped to the window
    const fadedX = calls.filter((c) => c.name === 'moveTo' && c.alpha === 0.5).map((c) => c.args[0] as number);
    expect(Math.min(...fadedX)).toBeLessThan(win.x); // the stroke outside the window fades in
    const dim = calls.find((c) => c.name === 'fill' && c.args[0] === 'evenodd');
    expect(dim?.fill).toBe(`rgba(30, 35, 45, ${FOCUS_DIM_ALPHA * 0.5})`);
  });

  it('mix 0 draws no focus layer', () => {
    const { b } = setup();
    const { ctx, calls } = recCtx();
    expect(drawFocusLayer(ctx, b, focusGeometry(pageCam, BOUNDS, IDENTITY, W, H, bars), 0)).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('a finished stroke goes straight to the main layer only inside the window', () => {
  const g = focusGeometry(pageCam, BOUNDS, IDENTITY, W, H, bars);

  it('inside: drawn clipped to the window; crossing the window edge: the frame must be redrawn', () => {
    const inside = stroke([[100, 100], [140, 120]]);
    const crossing = stroke([[-10, 100], [40, 120]]);
    const a = recCtx();
    expect(drawFinishedInWindow(a.ctx, 1, g, inside, g.cam, outlineOf(inside))).toBe(true);
    expect(clipRects(a.calls)).toEqual([[intersectRect(g.window, g.work)]]);
    const c = recCtx();
    expect(drawFinishedInWindow(c.ctx, 1, g, crossing, g.cam, outlineOf(crossing))).toBe(false);
    expect(c.calls).toHaveLength(0);
  });
});
