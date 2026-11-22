import { describe, expect, it } from 'vitest';
import { moveBlock, resizeBlock } from '../src/model/edits';
import { MIN_BLOCK_H, MIN_BLOCK_W, handleEdges, moveAxis, moveRect, resizeRect } from '../src/model/placement';
import { Page } from '../src/model/page';
import { CanvasObject } from '../src/model/canvasObject';
import { MAX_PAGE_SIDE, canPlace, pageBoundsOf } from '../src/model/growth';
import type { Rect } from '../src/view/camera';

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const others = [r(0, 0, 640, 420)];
const fits = (rect: Rect, rest: Rect[] = others) => canPlace(rest, rect);

describe('move within the ceiling (М-4, Р-6.2)', () => {
  it('free move far from the ceiling', () => {
    expect(moveRect(r(1000, 1000, 640, 420), 300, -200, others)).toEqual(r(1300, 800, 640, 420));
    expect(moveRect(r(1000, 1000, 640, 420), -3000, -5000, others)).toEqual(r(-2000, -4000, 640, 420));
  });

  it('a block dragged past the ceiling stops at the last allowed position (right, down)', () => {
    const m = moveRect(r(1000, 1000, 640, 420), 50_000, 50_000, others);
    // others start at 0 → the window is [0, 20 480]
    expect(m).toEqual(r(MAX_PAGE_SIDE - 640, MAX_PAGE_SIDE - 420, 640, 420));
    expect(fits(m)).toBe(true);
    expect(fits({ ...m, x: m.x + 1 })).toBe(false);
    expect(fits({ ...m, y: m.y + 1 })).toBe(false);
  });

  it('… and to the left and up', () => {
    const m = moveRect(r(1000, 1000, 640, 420), -50_000, -50_000, others);
    // others end at 640 → the lowest window holding them is [−19 456, 1024]
    expect(m).toEqual(r(-19_456, -19_456, 640, 420));
    expect(fits(m)).toBe(true);
    expect(fits({ ...m, x: m.x - 1 })).toBe(false);
  });

  it('without other contents the block moves anywhere', () => {
    expect(moveRect(r(0, 0, 640, 420), 1e6, -1e6, [])).toEqual(r(1e6, -1e6, 640, 420));
  });

  it('a block almost as large as the ceiling stays in its window (gaps between windows)', () => {
    const big = 20_000;
    expect(moveAxis(null, big, 100, 5000, 1024, MAX_PAGE_SIDE)).toBe(480);
    expect(moveAxis(null, big, 100, -5000, 1024, MAX_PAGE_SIDE)).toBe(0);
  });

  it('moving to the edge grows the page; the block is never placed past the ceiling', () => {
    const p = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => 1, (() => { let n = 0; return () => `id${n++}`; })());
    const a = p.addCanvas(r(0, 0, 640, 420))!;
    const b = p.addCanvas(r(700, 0, 640, 420))!;
    expect(p.bounds).toEqual(r(0, 0, 2048, 1024));
    moveBlock(b, moveRect(b.bounds, 5000, 3000, p.contentRects(b)));
    expect(p.bounds).toEqual(r(0, 0, 7168, 4096)); // b at 5700…6340, 3000…3420
    moveBlock(b, moveRect(b.bounds, 1e6, 0, p.contentRects(b)));
    expect(p.bounds.w).toBe(MAX_PAGE_SIDE);
    expect(b.bounds.x + b.bounds.w).toBe(MAX_PAGE_SIDE);
    expect(a.bounds).toEqual(r(0, 0, 640, 420));
  });
});

describe('resize: minimum size and ceiling', () => {
  const start = r(1000, 1000, 640, 420);

  it('handles move the right edges', () => {
    expect(handleEdges('nw')).toEqual({ x: -1, y: -1 });
    expect(handleEdges('e')).toEqual({ x: 1, y: 0 });
    expect(handleEdges('s')).toEqual({ x: 0, y: 1 });
    expect(resizeRect(start, 'se', 100, 50, others)).toEqual(r(1000, 1000, 740, 470));
    expect(resizeRect(start, 'nw', -100, -50, others)).toEqual(r(900, 950, 740, 470));
    expect(resizeRect(start, 'n', 999, 30, others)).toEqual(r(1000, 1030, 640, 390)); // x ignored for n
    expect(resizeRect(start, 'w', 40, 999, others)).toEqual(r(1040, 1000, 600, 420));
  });

  it('minimum 160 × 120, opposite edges stay', () => {
    expect([MIN_BLOCK_W, MIN_BLOCK_H]).toEqual([160, 120]);
    expect(resizeRect(start, 'se', -10_000, -10_000, others)).toEqual(r(1000, 1000, 160, 120));
    expect(resizeRect(start, 'nw', 10_000, 10_000, others)).toEqual(r(1480, 1300, 160, 120));
    expect(resizeRect(start, 'ne', -10_000, 10_000, others)).toEqual(r(1000, 1300, 160, 120));
  });

  it('the block stops at the ceiling while growing', () => {
    const big = resizeRect(start, 'se', 1e6, 1e6, others);
    expect(big).toEqual(r(1000, 1000, MAX_PAGE_SIDE - 1000, MAX_PAGE_SIDE - 1000));
    expect(fits(big)).toBe(true);
    const left = resizeRect(start, 'nw', -1e6, -1e6, others);
    // the high edges (1640, 1420) and the others (up to 640) must fit one window: lowest start −18 432
    expect(left).toEqual(r(-18_432, -18_432, 1640 + 18_432, 1420 + 18_432));
    expect(fits(left)).toBe(true);
    expect(fits({ ...left, x: left.x - 1, w: left.w + 1 })).toBe(false);
    expect(pageBoundsOf([...others, left]).w).toBe(MAX_PAGE_SIDE);
  });
});

describe('resize keeps the drawing in place on the page', () => {
  const stroke = (x: number, y: number) => ({
    tool: 0,
    color: 0x1d1d1fff,
    width: 2,
    quantStep: 1 / 16,
    points: [
      { x, y, pressure: 0.5, t: 0 },
      { x: x + 10.3, y: y + 4.7, pressure: 0.6, t: 8 },
    ],
  });

  function make() {
    return new CanvasObject({ id: 'c', bounds: r(1000, 1000, 640, 420), z: 0, updatedAt: 0, strokes: [stroke(50.25, 60.5), stroke(300, 200)] });
  }
  const pagePoints = (o: ReturnType<typeof make>) =>
    o.strokes.flatMap((s) => s.points.map((p) => [p.x + o.bounds.x, p.y + o.bounds.y]));

  it('left/top edge moved: strokes shift by the opposite amount in local coordinates', () => {
    const o = make();
    const before = pagePoints(o);
    resizeBlock(o, resizeRect(o.bounds, 'nw', -137.5, 42.25, []));
    expect(o.bounds).toEqual(r(862.5, 1042.25, 777.5, 377.75));
    expect(o.strokes[0]!.points[0]).toMatchObject({ x: 50.25 + 137.5, y: 60.5 - 42.25 });
    pagePoints(o).forEach(([x, y], i) => {
      expect(x).toBeCloseTo(before[i]![0]!, 9);
      expect(y).toBeCloseTo(before[i]![1]!, 9);
    });
    expect(o.strokes.every((s) => s.quantStep === 1 / 16)).toBe(true);
  });

  it('right/bottom edge moved: strokes untouched (same objects, same contentHash)', () => {
    const o = make();
    const strokes = o.strokes;
    const hash = o.contentHash;
    resizeBlock(o, resizeRect(o.bounds, 'se', 200, 100, []));
    expect(o.strokes).toBe(strokes);
    expect(o.contentHash).toBe(hash);
    expect(o.bounds).toEqual(r(1000, 1000, 840, 520));
  });
});
