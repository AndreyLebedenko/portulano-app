import { describe, expect, it } from 'vitest';
import { PAGE_SCALE, toScreen, type Camera, type Rect } from '../src/view/camera';
import { PANEL_GAP, PANEL_MARGIN, focusFrame, placePanel } from '../src/view/layout';

const W = 820;
const H = 1180;
const block: Rect = { x: 100, y: 50, w: 640, h: 420 };

function screenRect(cam: Camera, r: Rect): Rect {
  const a = toScreen(cam, r);
  return { x: a.x, y: a.y, w: r.w * cam.scale, h: r.h * cam.scale };
}

describe('focus frame between the top bar and the measured bottom toolbar', () => {
  for (const bottom of [80, 140]) {
    it(`toolbar ${bottom} px: the block is fully between the bars`, () => {
      const r = screenRect(focusFrame(block, W, H, { top: 64, bottom }, 0.92, PAGE_SCALE), block);
      expect(r.y).toBeGreaterThanOrEqual(64);
      expect(r.y + r.h).toBeLessThanOrEqual(H - bottom + 1e-9);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(W);
    });
  }

  it('a tall block in landscape: a two-row toolbar shrinks the frame instead of covering it', () => {
    const tall: Rect = { x: 0, y: 0, w: 400, h: 900 };
    const one = screenRect(focusFrame(tall, 1180, 820, { top: 64, bottom: 70 }, 0.92, PAGE_SCALE), tall);
    const two = screenRect(focusFrame(tall, 1180, 820, { top: 64, bottom: 130 }, 0.92, PAGE_SCALE), tall);
    expect(two.h).toBeLessThan(one.h);
    expect(two.y + two.h).toBeLessThanOrEqual(820 - 130);
    expect(one.y + one.h).toBeLessThanOrEqual(820 - 70);
  });
});

describe('floating panel stays in the visible area', () => {
  const insets = { top: 64, bottom: 130 };
  const pw = 160;
  const ph = 52;

  it('above the target when there is room', () => {
    expect(placePanel({ x: 300, y: 400, w: 200, h: 100 }, pw, ph, W, H, insets)).toEqual({ left: 320, top: 400 - ph - PANEL_GAP });
  });

  it('below when there is no room above', () => {
    expect(placePanel({ x: 300, y: 70, w: 200, h: 100 }, pw, ph, W, H, insets).top).toBe(70 + 100 + PANEL_GAP);
  });

  it('a target filling the screen: at the top of the free area, never under the bottom toolbar', () => {
    const p = placePanel({ x: -500, y: -500, w: 3000, h: 3000 }, pw, ph, W, H, insets);
    expect(p.top).toBe(64);
  });

  it('a target near the bottom toolbar: the panel is pushed up out of it', () => {
    const p = placePanel({ x: 300, y: H - 100, w: 200, h: 400 }, pw, ph, W, H, insets);
    expect(p.top + ph).toBeLessThanOrEqual(H - insets.bottom);
    expect(p.top).toBeGreaterThanOrEqual(insets.top);
  });

  it('horizontally clamped to the screen edges', () => {
    expect(placePanel({ x: -900, y: 500, w: 100, h: 100 }, pw, ph, W, H, insets).left).toBe(PANEL_MARGIN);
    expect(placePanel({ x: 5000, y: 500, w: 100, h: 100 }, pw, ph, W, H, insets).left).toBe(W - pw - PANEL_MARGIN);
  });

  it('target off screen (above or below): the panel is still on screen', () => {
    for (const y of [-2000, 5000]) {
      const p = placePanel({ x: 300, y, w: 200, h: 100 }, pw, ph, W, H, insets);
      expect(p.top).toBeGreaterThanOrEqual(insets.top);
      expect(p.top + ph).toBeLessThanOrEqual(H - insets.bottom);
    }
  });
});
