import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasObject } from '../src/model/canvasObject';
import { generateTestCanvas } from '../src/model/testPage';
import {
  MIN_DENSITY,
  PREVIEW_BUDGET_BYTES,
  PREVIEW_MAX_SIDE,
  chooseLod,
  fitDensity,
  maxDensity,
  nextBuild,
  planEviction,
  previewSize,
  rectDistance,
} from '../src/app/previewPlan';
import { PreviewManager } from '../src/app/previews';

const block = { x: 0, y: 0, w: 640, h: 420 };

describe('preview resolution by screen size (LOD)', () => {
  it('power-of-two density not below what the screen needs', () => {
    expect(chooseLod(block, 1)).toEqual({ kind: 'preview', density: 1 });
    expect(chooseLod(block, 1.01)).toEqual({ kind: 'preview', density: 2 });
    expect(chooseLod(block, 0.3)).toEqual({ kind: 'preview', density: 0.5 });
    expect(chooseLod(block, 0.25)).toEqual({ kind: 'preview', density: 0.25 });
    expect(chooseLod(block, 0.0001)).toEqual({ kind: 'preview', density: MIN_DENSITY });
  });

  it('a small block on screen gets a small bitmap (not a fixed 2048 px one)', () => {
    const d = (chooseLod(block, 0.2) as { density: number }).density;
    expect(previewSize(block, d)).toEqual({ density: 0.25, w: 160, h: 105, bytes: 160 * 105 * 4 });
  });

  it('never above PREVIEW_MAX_SIDE; beyond it the block is drawn as vectors', () => {
    const cap = maxDensity(block); // 2048 / 640 = 3.2
    expect(cap).toBeCloseTo(3.2, 12);
    expect(chooseLod(block, 3)).toEqual({ kind: 'preview', density: cap }); // pow2 would be 4 > cap
    expect(previewSize(block, cap).w).toBe(PREVIEW_MAX_SIDE);
    expect(chooseLod(block, 3.3)).toEqual({ kind: 'vector' });
  });

  it('30 previews of 2048 px per side do not fit the 96 MB budget', () => {
    expect(PREVIEW_BUDGET_BYTES).toBe(96 * 1024 * 1024);
    expect(30 * previewSize(block, maxDensity(block)).bytes).toBeGreaterThan(PREVIEW_BUDGET_BYTES);
  });
});

describe('eviction by memory budget', () => {
  const MB = 1024 * 1024;
  const entries = [
    { id: 'near', bytes: 10 * MB, distance: 0 },
    { id: 'mid', bytes: 10 * MB, distance: 500 },
    { id: 'far', bytes: 10 * MB, distance: 3000 },
    { id: 'farther', bytes: 10 * MB, distance: 9000 },
  ];

  it('nothing is freed while within the budget', () => {
    expect(planEviction(entries, 10 * MB, 50 * MB)).toEqual({ evict: [], fits: true });
  });

  it('frees the farthest from the viewport first, only as much as needed', () => {
    expect(planEviction(entries, 15 * MB, 50 * MB)).toEqual({ evict: ['farther'], fits: true });
    expect(planEviction(entries, 25 * MB, 50 * MB)).toEqual({ evict: ['farther', 'far'], fits: true });
  });

  it('kept (visible) previews are never freed; reports when it cannot fit', () => {
    const r = planEviction(entries, 45 * MB, 50 * MB, new Set(['near', 'mid']));
    expect(r.evict).toEqual(['farther', 'far']);
    expect(r.fits).toBe(false);
  });

  it('fitDensity halves the density until the bitmap fits', () => {
    expect(fitDensity(block, 2, previewSize(block, 2).bytes)).toBe(2);
    expect(fitDensity(block, 2, previewSize(block, 2).bytes - 1)).toBe(1);
    expect(fitDensity(block, 2, 0)).toBeNull();
  });

  it('distance to the viewport and build order (no preview first, then nearest)', () => {
    expect(rectDistance({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toBe(0);
    expect(rectDistance({ x: 0, y: 0, w: 10, h: 10 }, { x: 13, y: 14, w: 10, h: 10 })).toBe(5);
    const order = nextBuild([
      { id: 'a', density: 1, distance: 0, hasSomething: true },
      { id: 'b', density: 1, distance: 800, hasSomething: false },
      { id: 'c', density: 1, distance: 100, hasSomething: false },
    ]);
    expect(order?.id).toBe('c');
  });
});

// ---- PreviewManager with a fake DOM canvas ----

interface FakeCanvas {
  width: number;
  height: number;
  getContext(): unknown;
}

let created: FakeCanvas[] = [];

function fakeDocument() {
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  return {
    createElement: () => {
      const c: FakeCanvas = { width: 0, height: 0, getContext: () => ctx };
      created.push(c);
      return c;
    },
  };
}

/** Live bitmap memory of the fake canvases (freed ones have size 0). */
const liveBytes = () => created.reduce((s, c) => s + c.width * c.height * 4, 0);

describe('PreviewManager: time-sliced building and budget', () => {
  /** Every clock read advances time by 0.25 ms, so a 2 ms slice draws only a few strokes. */
  let t = 0;
  const clock = () => (t += 0.25);
  beforeEach(() => {
    created = [];
    t = 0;
    vi.stubGlobal('document', fakeDocument());
  });
  afterEach(() => vi.unstubAllGlobals());

  const objs = Array.from({ length: 6 }, (_, i) =>
    new CanvasObject({ id: `o${i}`, bounds: { x: i * 1000, y: 0, w: 640, h: 420 }, z: i, updatedAt: 0, strokes: generateTestCanvas(5, i, 40) }),
  );

  /** Frames of 2 ms slices until there is nothing left to build. */
  function run(m: PreviewManager, distance: (id: string) => number, frames = 500): void {
    for (let n = 0; n < frames; n++) {
      m.step(t + 2, distance);
      const st = m.stats();
      if (st.queued === 0 && st.building === null) return;
    }
    throw new Error('preview building did not finish');
  }

  it('a preview is built over several slices, not in one go', () => {
    let tick = 0;
    const m = new PreviewManager(PREVIEW_BUDGET_BYTES, () => (tick += 0.3));
    m.beginCollect();
    m.request(objs[0]!, 1, 0);
    m.step(tick + 1, () => 0); // ~3 clock reads → a handful of strokes
    expect(m.bitmap(objs[0]!)).toBeUndefined();
    expect(m.stats().building).toBe('o0');
    for (let i = 0; i < 100 && !m.bitmap(objs[0]!); i++) m.step(tick + 1, () => 0);
    expect(m.bitmap(objs[0]!)).toBeDefined();
    expect(m.fresh(objs[0]!)).toBe(true);
  });

  it('the preview is invalidated by contentHash: an edit makes it stale', () => {
    const o = new CanvasObject({ id: 'e', bounds: block, z: 0, updatedAt: 0, strokes: generateTestCanvas(9, 0, 5) });
    const m = new PreviewManager(PREVIEW_BUDGET_BYTES, () => 0);
    m.beginCollect();
    m.request(o, 1, 0);
    m.step(1e9, () => 0); // clock never reaches the deadline… so cap by the work itself:
    expect(m.fresh(o)).toBe(true);
    o.addStroke(generateTestCanvas(9, 1, 1)[0]!);
    expect(m.fresh(o)).toBe(false);
    o.setStrokes(o.strokes.slice(0, 5)); // back to the same content → same hash → fresh again
    expect(m.fresh(o)).toBe(true);
  });

  it('memory stays within the budget while panning; far previews are freed first', () => {
    const one = previewSize(block, 1).bytes; // 640×420×4
    const budget = Math.floor(one * 3.5);
    const m = new PreviewManager(budget, clock);
    // Pan from block 0 to block 5: at each position only the block under the viewport is visible.
    for (let pos = 0; pos < objs.length; pos++) {
      const distance = (id: string) => Math.abs(Number(id.slice(1)) - pos) * 1000;
      m.beginCollect();
      m.request(objs[pos]!, 1, 0);
      run(m, distance);
      expect(m.bitmap(objs[pos]!)).toBeDefined();
      expect(m.stats().bytes).toBeLessThanOrEqual(budget);
      expect(liveBytes()).toBeLessThanOrEqual(budget); // freed canvases really give memory back
    }
    // Budget holds 3 previews: the three nearest to the end of the pan are kept.
    expect(objs.map((o) => (m.bitmap(o) ? 1 : 0))).toEqual([0, 0, 0, 1, 1, 1]);
    expect(m.stats().count).toBe(3);
  });

  it('when the visible blocks alone exceed the budget, the new preview is built at a lower density', () => {
    const big = previewSize(block, 2).bytes;
    const m = new PreviewManager(Math.floor(big * 1.5), clock);
    m.beginCollect();
    m.request(objs[0]!, 2, 0);
    m.request(objs[1]!, 2, 0);
    run(m, () => 0);
    expect(m.stats().count).toBe(2);
    expect(m.stats().bytes).toBeLessThanOrEqual(Math.floor(big * 1.5));
    const sizes = created.filter((c) => c.width > 0).map((c) => c.width).sort((a, b) => a - b);
    expect(sizes).toEqual([640, 1280]); // second one halved to 1 px per unit
  });

  it('a block no longer requested is not built; clear() frees everything', () => {
    const m = new PreviewManager(PREVIEW_BUDGET_BYTES, clock);
    m.beginCollect();
    m.request(objs[0]!, 1, 0);
    m.step(t + 0.0001, () => 0);
    m.beginCollect(); // the block scrolled away
    run(m, () => 0);
    expect(m.bitmap(objs[0]!)).toBeUndefined();
    m.beginCollect();
    m.request(objs[1]!, 1, 0);
    run(m, () => 0);
    m.clear();
    expect(m.stats()).toMatchObject({ count: 0, bytes: 0 });
    expect(liveBytes()).toBe(0);
  });
  it('moving a block keeps its preview; resizing makes it stale and hides the stretched bitmap', () => {
    const o = new CanvasObject({ id: 'r', bounds: block, z: 0, updatedAt: 0, strokes: generateTestCanvas(9, 0, 5) });
    const m = new PreviewManager(PREVIEW_BUDGET_BYTES, () => 0);
    m.beginCollect();
    m.request(o, 1, 0);
    m.step(1e9, () => 0);
    expect(m.fresh(o)).toBe(true);
    const builds = created.length;
    o.setBounds({ ...block, x: 500, y: -300 }); // move: same size, same content
    expect(m.fresh(o)).toBe(true);
    expect(m.bitmap(o)).toBeDefined();
    m.step(1e9, () => 0);
    expect(created.length).toBe(builds); // nothing rebuilt
    o.setBounds({ x: 500, y: -300, w: 800, h: 420 }); // resize at the right edge: contentHash unchanged
    expect(m.fresh(o)).toBe(false);
    expect(m.bitmap(o)).toBeUndefined();
    m.beginCollect();
    m.request(o, 1, 0);
    m.step(1e9, () => 0);
    expect(m.fresh(o)).toBe(true);
    expect(created[created.length - 1]!.width).toBe(800);
  });
});
