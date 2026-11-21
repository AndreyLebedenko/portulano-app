import { describe, expect, it } from 'vitest';
import {
  CANVAS_SCALE,
  IDENTITY,
  PAGE_SCALE,
  composeCanvas,
  fitRect,
  lerpCamera,
  pan,
  pinch,
  screenToBlock,
  toScreen,
  toWorld,
  type Camera,
  type Vec,
} from '../src/view/camera';
import { chooseQuantStep } from '../src/ink/stroke';

const close = (a: Vec, b: Vec, eps: number) => {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(eps);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(eps);
};

describe('camera transforms', () => {
  it('toScreen and toWorld are inverse', () => {
    const cam: Camera = { x: -123.4, y: 56.7, scale: 2.5 };
    const p = { x: 10.25, y: -3.5 };
    expect(toScreen(cam, p)).toEqual({ x: 10.25 * 2.5 - 123.4, y: -3.5 * 2.5 + 56.7 });
    close(toWorld(cam, toScreen(cam, p)), p, 1e-12);
  });

  it('pan moves the content by the finger delta', () => {
    const cam = pan({ x: 5, y: 6, scale: 3 }, 10, -4);
    expect(cam).toEqual({ x: 15, y: 2, scale: 3 });
  });

  it('fitRect centres the rectangle and fills the viewport fraction', () => {
    const cam = fitRect({ x: 100, y: 200, w: 400, h: 200 }, 1000, 800, 0.9, PAGE_SCALE);
    expect(cam.scale).toBeCloseTo(2.25, 12); // min(900/400, 720/200)
    close(toScreen(cam, { x: 300, y: 300 }), { x: 500, y: 400 }, 1e-9);
  });
});

describe('pinch', () => {
  const lim = { min: 1e-9, max: 1e9 };

  it('keeps the world points under both fingers under the fingers (pure zoom)', () => {
    const cam: Camera = { x: 30, y: -20, scale: 1.7 };
    const a0 = { x: 100, y: 100 }, b0 = { x: 300, y: 200 };
    const a1 = { x: 50, y: 75 }, b1 = { x: 350, y: 225 }; // spread ×1.5 around the same centre
    const wa = toWorld(cam, a0), wb = toWorld(cam, b0);
    const next = pinch(cam, a0, b0, a1, b1, lim);
    expect(next.scale).toBeCloseTo(1.7 * 1.5, 12);
    close(toScreen(next, wa), a1, 1e-9);
    close(toScreen(next, wb), b1, 1e-9);
  });

  it('keeps the point under the pinch centre under the (moving) centre', () => {
    const cam: Camera = { x: 0, y: 0, scale: 1 };
    const a0 = { x: 0, y: 0 }, b0 = { x: 100, y: 0 };
    const a1 = { x: 40, y: 60 }, b1 = { x: 240, y: 60 }; // ×2 and moved
    const w = toWorld(cam, { x: 50, y: 0 });
    const next = pinch(cam, a0, b0, a1, b1, lim);
    close(toScreen(next, w), { x: 140, y: 60 }, 1e-9);
  });

  it('a long sequence of pinch steps keeps the anchor fixed (no drift)', () => {
    let cam: Camera = { x: 12, y: 34, scale: 1 };
    const centre = { x: 400, y: 300 };
    const anchor = toWorld(cam, centre);
    let d = 50;
    for (let i = 0; i < 400; i++) {
      const nd = d * 1.02; // zoom in ~ ×2700 in total
      cam = pinch(cam, { x: centre.x - d, y: centre.y }, { x: centre.x + d, y: centre.y }, { x: centre.x - nd, y: centre.y }, { x: centre.x + nd, y: centre.y }, CANVAS_SCALE);
      d = nd;
    }
    expect(cam.scale).toBeGreaterThan(2000);
    close(toScreen(cam, anchor), centre, 1e-6);
  });

  it('clamps the scale and still keeps the centre point fixed', () => {
    const cam: Camera = { x: 0, y: 0, scale: 9000 };
    const c = { x: 200, y: 200 };
    const w = toWorld(cam, c);
    const next = pinch(cam, { x: 150, y: 200 }, { x: 250, y: 200 }, { x: 0, y: 200 }, { x: 400, y: 200 }, CANVAS_SCALE);
    expect(next.scale).toBe(CANVAS_SCALE.max);
    close(toScreen(next, w), c, 1e-6);
    const out = pinch({ x: 0, y: 0, scale: 0.3 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 40, y: 0 }, { x: 60, y: 0 }, CANVAS_SCALE);
    expect(out.scale).toBe(CANVAS_SCALE.min);
  });

  it('canvas limits are ×0.25 … ×10 000 independent of block size', () => {
    expect(CANVAS_SCALE).toEqual({ min: 0.25, max: 10_000 });
  });
});

describe('screen ↔ page ↔ canvas-local', () => {
  const page: Camera = { x: -180.5, y: 42.25, scale: 1.37 };
  const block = { x: 780, y: 120 };

  it('composite camera equals the chain screen → page → block → local', () => {
    const inner: Camera = { x: -55.5, y: 13.25, scale: 4.2 };
    const cam = composeCanvas(page, block, inner);
    const s = { x: 512.3, y: 384.7 };
    const viaChain = toWorld(inner, screenToBlock(page, block, s));
    close(toWorld(cam, s), viaChain, 1e-12);
    close(toScreen(cam, viaChain), s, 1e-9);
  });

  it('pinch inside the block in block space keeps the local point under the fingers on screen', () => {
    const inner: Camera = { x: 10, y: 10, scale: 3 };
    const a0 = { x: 400, y: 300 }, b0 = { x: 500, y: 380 };
    const a1 = { x: 380, y: 290 }, b1 = { x: 560, y: 410 };
    const camBefore = composeCanvas(page, block, inner);
    const tb = (p: Vec) => screenToBlock(page, block, p);
    const nextInner = pinch(inner, tb(a0), tb(b0), tb(a1), tb(b1), CANVAS_SCALE);
    const camAfter = composeCanvas(page, block, nextInner);
    const m0 = toWorld(camBefore, { x: 450, y: 340 });
    close(toScreen(camAfter, m0), { x: 470, y: 350 }, 1e-9);
    expect(nextInner.scale / inner.scale).toBeCloseTo(Math.hypot(180, 120) / Math.hypot(100, 80), 12);
  });

  it.each([12, 12.4, 100, 1000, 10_000])('precision at ×%d: screen → local → screen error ≪ quantStep', (z) => {
    // Inner camera zoomed to ×z around a point far from the origin.
    const focus = { x: 5432.123456789, y: -9876.98765 };
    const inner: Camera = { x: 320 - focus.x * z, y: 240 - focus.y * z, scale: z };
    const cam = composeCanvas(page, block, inner);
    const q = chooseQuantStep(cam.scale);
    for (const s of [{ x: 0.5, y: 0.5 }, { x: 700.25, y: 333.75 }, { x: 1024, y: 768 }]) {
      const l = toWorld(cam, s);
      close(toScreen(cam, l), s, 1e-6); // screen px
      const viaChain = toWorld(inner, screenToBlock(page, block, s));
      close(l, viaChain, q * 1e-3); // two paths agree far below quantStep
    }
    // Adjacent screen pixels map to distinct local points ~1/scale apart.
    const l0 = toWorld(cam, { x: 100, y: 100 });
    const l1 = toWorld(cam, { x: 101, y: 100 });
    expect((l1.x - l0.x) * cam.scale).toBeCloseTo(1, 6);
  });

  it('at inner ×1 local coordinates coincide with block space (preview = ×1 view)', () => {
    const cam = composeCanvas(page, block, IDENTITY);
    close(toScreen(cam, { x: 0, y: 0 }), toScreen(page, block), 1e-12);
    close(toScreen(cam, { x: 320, y: 320 }), toScreen(page, { x: block.x + 320, y: block.y + 320 }), 1e-9);
  });
});

describe('lerpCamera', () => {
  it('ends exactly at the endpoints and zooms geometrically', () => {
    const a: Camera = { x: 0, y: 0, scale: 1 };
    const b: Camera = { x: -3000, y: -2000, scale: 16 };
    expect(lerpCamera(a, b, 0, 800, 600)).toBe(a);
    expect(lerpCamera(a, b, 1, 800, 600)).toBe(b);
    expect(lerpCamera(a, b, 0.5, 800, 600).scale).toBeCloseTo(4, 12);
    expect(lerpCamera(IDENTITY, IDENTITY, 0.3, 10, 10)).toEqual(IDENTITY);
  });
});
