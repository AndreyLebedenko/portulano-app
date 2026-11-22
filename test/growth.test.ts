import { describe, expect, it } from 'vitest';
import { BLOCK_SIZE, MAX_PAGE_SIDE, canPlace, pageBoundsOf } from '../src/model/growth';
import { Page } from '../src/model/page';
import type { Stroke } from '../src/ink/stroke';

const r = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe('page bounds (Р-6.2, М-1)', () => {
  it('constants: block 1024, ceiling 20 480', () => {
    expect(BLOCK_SIZE).toBe(1024);
    expect(MAX_PAGE_SIDE).toBe(20_480);
  });

  it('empty page → one block at the origin', () => {
    expect(pageBoundsOf([])).toEqual(r(0, 0, 1024, 1024));
  });

  it('union of contents expanded outward to the block grid', () => {
    expect(pageBoundsOf([r(80, 80, 640, 420)])).toEqual(r(0, 0, 1024, 1024));
    expect(pageBoundsOf([r(80, 80, 640, 420), r(160, 580, 960, 540)])).toEqual(r(0, 0, 2048, 2048));
    expect(pageBoundsOf([r(1000, 10, 100, 10)])).toEqual(r(0, 0, 2048, 1024));
  });

  it('signed coordinates: grows left and up to negative block multiples', () => {
    expect(pageBoundsOf([r(-10, -2000, 20, 20)])).toEqual(r(-1024, -2048, 2048, 1024));
    expect(pageBoundsOf([r(-1024, -1024, 1024, 1024)])).toEqual(r(-1024, -1024, 1024, 1024));
  });

  it('content lying exactly on a grid line still occupies a block', () => {
    expect(pageBoundsOf([r(1024, 1024, 0, 0)])).toEqual(r(1024, 1024, 1024, 1024));
  });

  it('ceiling: 20 480 per side is allowed, one unit more is not', () => {
    expect(canPlace([r(0, 0, 10, 10)], r(20_000, 0, 480, 10))).toBe(true);
    expect(canPlace([r(0, 0, 10, 10)], r(20_000, 0, 481, 10))).toBe(false);
    expect(canPlace([r(0, 0, 10, 10)], r(0, -20_481, 10, 10))).toBe(false);
    expect(canPlace([], r(-5, -5, 10, 10))).toBe(true); // 2 × 2 blocks
    expect(canPlace([], r(0, 0, NaN, 10))).toBe(false);
  });
});

describe('Page growth', () => {
  const page = () => new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => 1000, (() => { let n = 0; return () => `id${n++}`; })());

  it('adding a canvas left/up of the page grows the bounds without moving existing objects', () => {
    const p = page();
    const a = p.addCanvas(r(100, 100, 640, 420))!;
    expect(p.bounds).toEqual(r(0, 0, 1024, 1024));
    const b = p.addCanvas(r(-900, -700, 640, 420))!;
    expect(b).not.toBeNull();
    expect(a.bounds).toEqual(r(100, 100, 640, 420));
    expect(b.bounds).toEqual(r(-900, -700, 640, 420));
    expect(p.bounds).toEqual(r(-1024, -1024, 2048, 2048));
  });

  it('a canvas that would push the page past the ceiling is not created', () => {
    const p = page();
    p.addCanvas(r(0, 0, 640, 420));
    expect(p.addCanvas(r(19_900, 0, 640, 420))).toBeNull();
    expect(p.live).toHaveLength(1);
    expect(p.addCanvas(r(19_000, 0, 640, 420))).not.toBeNull();
    expect(p.bounds.w).toBe(20_480);
  });

  it('annotation strokes count for the bounds; a far stroke is refused by canPlace', () => {
    const p = page();
    const s: Stroke = { tool: 0, color: 0, width: 2, quantStep: 1 / 16, points: [{ x: 3000, y: 10, pressure: 0.5, t: 0 }, { x: 3010, y: 20, pressure: 0.5, t: 8 }] };
    p.annotations.add(s);
    expect(p.bounds).toEqual(r(2048, 0, 1024, 1024));
    expect(p.canPlace(r(30_000, 0, 1, 1))).toBe(false);
    expect(p.canPlace(r(-17_000, 0, 1, 1))).toBe(true); // −17 408 … 3072 = 20 480
  });

  it('deleted objects do not count for the bounds', () => {
    const p = page();
    p.addCanvas(r(0, 0, 100, 100));
    const far = p.addCanvas(r(5000, 0, 100, 100))!;
    expect(p.bounds.w).toBe(5120);
    p.deleteObject(far);
    expect(p.bounds.w).toBe(1024);
  });
});
