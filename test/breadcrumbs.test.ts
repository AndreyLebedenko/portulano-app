import { describe, expect, it } from 'vitest';
import { Breadcrumbs, CRUMB_SETTLE_MS, crumbLabel } from '../src/view/breadcrumbs';
import { IDENTITY, type Camera } from '../src/view/camera';

const cam = (scale: number, x = 0, y = 0): Camera => ({ x, y, scale });
const scales = (b: Breadcrumbs) => b.crumbs.map((c) => c.scale);

describe('Breadcrumbs', () => {
  it('×1 exists from the start', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    expect(scales(b)).toEqual([1]);
    expect(b.tick(10_000)).toBe(false);
  });

  it('adds a crumb only after the scale is stable for 300 ms', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    b.observe(cam(4, -100, -50), 1000);
    expect(b.tick(1000 + CRUMB_SETTLE_MS - 1)).toBe(false);
    expect(scales(b)).toEqual([1]);
    expect(b.tick(1000 + CRUMB_SETTLE_MS)).toBe(true);
    expect(scales(b)).toEqual([1, 4]);
    expect(b.crumbs[1]!.camera).toEqual(cam(4, -100, -50));
  });

  it('pan without scale change does not restart the settle timer but updates the stored position', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    b.observe(cam(4), 1000);
    b.observe(cam(4, 30, 40), 1250); // pan only
    expect(b.tick(1300)).toBe(true);
    expect(b.crumbs[1]!.camera).toEqual(cam(4, 30, 40));
  });

  it('continuous zooming postpones the crumb', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    for (let t = 0; t <= 1000; t += 100) {
      b.observe(cam(1 + t / 100), t);
      expect(b.tick(t)).toBe(false);
    }
    expect(b.tick(1300)).toBe(true);
    expect(scales(b)).toEqual([1, 11]);
  });

  it('needs more than ×2 relative to the last crumb', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    b.observe(cam(2), 0);
    expect(b.tick(1000)).toBe(false); // exactly twice: not more than twice
    b.observe(cam(2.01), 1000);
    expect(b.tick(2000)).toBe(true);
    b.observe(cam(4), 2000);
    expect(b.tick(3000)).toBe(false); // 4 / 2.01 < 2
    b.observe(cam(12.4), 3000);
    expect(b.tick(4000)).toBe(true);
    expect(scales(b)).toEqual([1, 2.01, 12.4]);
  });

  it('zooming out below a crumb removes it and all deeper crumbs, ×1 stays', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    for (const [s, t] of [[4, 0], [12, 1000], [50, 2000]] as const) {
      b.observe(cam(s), t);
      b.tick(t + 400);
    }
    expect(scales(b)).toEqual([1, 4, 12, 50]);
    b.observe(cam(11.9), 3000);
    expect(scales(b)).toEqual([1, 4]);
    b.observe(cam(0.25), 3100);
    expect(scales(b)).toEqual([1]);
    expect(b.tick(5000)).toBe(false); // zooming out does not create crumbs below ×1
  });

  it('returning exactly to a crumb keeps it', () => {
    const b = new Breadcrumbs(IDENTITY, 0);
    b.observe(cam(4), 0);
    b.tick(400);
    b.observe(cam(12), 500);
    b.tick(900);
    b.observe(cam(4), 1000); // animation to the ×4 crumb ends exactly at its scale
    expect(scales(b)).toEqual([1, 4]);
  });
});

describe('crumbLabel', () => {
  it.each([
    [1, '×1'],
    [4, '×4'],
    [12.4, '×12.4'],
    [12.04, '×12'],
    [350.6, '×351'],
  ])('%d → %s', (s, l) => expect(crumbLabel(s)).toBe(l));
});
