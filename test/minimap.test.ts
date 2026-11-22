import { describe, expect, it } from 'vitest';
import { toScreen, visibleWorld } from '../src/view/camera';
import { MINIMAP_MAX_H, MINIMAP_MAX_W, centerOn, minimapCamera, minimapSize, minimapToPage } from '../src/view/minimap';

const page = { x: -1024, y: 0, w: 4096, h: 2048 };

describe('minimap transforms (Р-6.8, М-2)', () => {
  it('size keeps the page aspect inside the max box', () => {
    expect(minimapSize(page)).toEqual({ w: MINIMAP_MAX_W, h: MINIMAP_MAX_W / 2 });
    expect(minimapSize({ x: 0, y: 0, w: 1024, h: 20_480 })).toEqual({ w: 24, h: MINIMAP_MAX_H }); // min width 24
  });

  it('page bounds are fitted inside the padding and centred', () => {
    const cam = minimapCamera(page, 200, 100, 4);
    const a = toScreen(cam, { x: page.x, y: page.y });
    const b = toScreen(cam, { x: page.x + page.w, y: page.y + page.h });
    // 4096 × 2048 into 192 × 92: height-limited → touches the top/bottom padding, centred horizontally.
    expect(a.y).toBeCloseTo(4, 9);
    expect(b.y).toBeCloseTo(96, 9);
    expect((a.x + b.x) / 2).toBeCloseTo(100, 9);
    expect(a.x).toBeGreaterThanOrEqual(4);
    expect(b.x).toBeLessThanOrEqual(196);
  });

  it('minimap → page is the inverse of page → minimap', () => {
    const cam = minimapCamera(page, 200, 100);
    for (const p of [{ x: -1024, y: 0 }, { x: 0, y: 0 }, { x: 2000, y: 1500 }]) {
      const back = minimapToPage(cam, toScreen(cam, p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
  });

  it('tap: the page point under the finger becomes the viewport centre, scale kept', () => {
    const cam = minimapCamera(page, 200, 100);
    const pageCam = { x: 30, y: -40, scale: 0.75 };
    const target = minimapToPage(cam, { x: 150, y: 20 });
    const moved = centerOn(pageCam, target, 1024, 768);
    expect(moved.scale).toBe(0.75);
    const c = toScreen(moved, target);
    expect(c.x).toBeCloseTo(512, 9);
    expect(c.y).toBeCloseTo(384, 9);
    const v = visibleWorld(moved, 1024, 768);
    expect(v.x + v.w / 2).toBeCloseTo(target.x, 9);
    expect(v.y + v.h / 2).toBeCloseTo(target.y, 9);
  });

  it('drag: following points move the viewport by the corresponding page distance', () => {
    const cam = minimapCamera(page, 200, 100);
    const pageCam = { x: 0, y: 0, scale: 0.5 };
    const v1 = visibleWorld(centerOn(pageCam, minimapToPage(cam, { x: 50, y: 50 }), 800, 600), 800, 600);
    const v2 = visibleWorld(centerOn(pageCam, minimapToPage(cam, { x: 60, y: 50 }), 800, 600), 800, 600);
    expect(v2.x - v1.x).toBeCloseTo(10 / cam.scale, 6);
    expect(v2.y - v1.y).toBeCloseTo(0, 9);
  });
});
