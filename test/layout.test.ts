import { describe, expect, it } from 'vitest';
import { PAGE_SCALE, toScreen, type Camera, type Rect } from '../src/view/camera';
import {
  PANEL_GAP,
  PANEL_MARGIN,
  TEXT_FOCUS_MARGIN,
  ZONE_H,
  columnSize,
  focusFrame,
  freeArea,
  placeColumn,
  placePanel,
  textFocusFrame,
  workArea,
  zoneRect,
} from '../src/view/layout';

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

describe('the column at the right edge takes a strip of the screen (step 11)', () => {
  const right = 68;
  const insets = { top: 64, bottom: 76, right };

  for (const [w, h] of [[1180, 820], [820, 1180], [390, 700]] as const) {
    it(`canvas focus on ${w} × ${h}: a wide block is framed left of the column and centred there`, () => {
      const wide: Rect = { x: 30, y: 40, w: 900, h: 200 };
      const r = screenRect(focusFrame(wide, w, h, insets, 0.92, PAGE_SCALE), wide);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(w - right + 1e-9);
      expect(r.x + r.w / 2).toBeCloseTo((w - right) / 2);
    });

    it(`text focus on ${w} × ${h}: the block, wide or narrow, does not go under the column`, () => {
      for (const width of [80, 480, 2000]) {
        const rect: Rect = { x: 100, y: 200, w: width, h: 96 };
        const r = screenRect(textFocusFrame(rect, w, h, insets, PAGE_SCALE), rect);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(w - right + 1e-9);
        expect(r.x + r.w / 2).toBeCloseTo((w - right) / 2);
        expect(r.y).toBeLessThanOrEqual(insets.top + TEXT_FOCUS_MARGIN + 1e-9);
      }
    });
  }

  it('the work area of focus (what is drawn and what "Показать" takes) stays the whole width; the free area stops at the column', () => {
    expect(workArea(1180, 820, insets)).toEqual({ x: 0, y: 64, w: 1180, h: 680 });
    expect(freeArea(1180, 820, insets)).toEqual({ x: 0, y: 64, w: 1180 - right, h: 680 });
    expect(zoneRect(1180, 820, insets).w).toBe(1180);
  });

  it('a floating panel of a target at the right edge stays left of the column', () => {
    const p = placePanel({ x: 1100, y: 300, w: 80, h: 100 }, 160, 52, 1180, 820, insets);
    expect(p.left).toBe(1180 - right - 160 - PANEL_MARGIN);
  });
});

describe('where the column goes (step 11)', () => {
  const one = columnSize(1);
  /** The bottom edge of the placed column. */
  const end = (p: { top: number; columns: number }) => p.top + columnSize(p.columns).h;

  it('five places of 44 px with gaps of 4 px: 52 × 244 in one column', () => {
    expect(one).toEqual({ w: 52, h: 244 });
    expect(columnSize(2)).toEqual({ w: 100, h: 148 });
    expect(columnSize(3)).toEqual({ w: 148, h: 100 });
  });

  it('in the middle of the screen when nothing is in the way, on the page and in focus alike', () => {
    const page = placeColumn(820, 168, 0);
    const focus = placeColumn(820, 8, 0);
    expect(page).toEqual({ columns: 1, top: (820 - one.h) / 2 });
    expect(focus).toEqual(page);
  });

  it('a low landscape screen, text focus: it moves up only as far as needed to stay above the input zone', () => {
    const floor = 76 + ZONE_H;
    const p = placeColumn(780, 8, floor);
    expect(p.columns).toBe(1);
    expect(end(p)).toBe(zoneRect(1180, 780, { top: 64, bottom: 76 }).y);
    expect(placeColumn(1180, 8, floor)).toEqual(placeColumn(1180, 8, 0)); // portrait: the middle is above the zone anyway
  });

  it('under the on-screen keyboard it never goes: the whole column stays above the panel', () => {
    const floor = 400 + 76; // the keyboard and the text panel
    const p = placeColumn(820, 8, floor);
    expect(p.columns).toBe(1);
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(end(p)).toBeLessThanOrEqual(820 - floor);
  });

  it('it does not run onto the minimap', () => {
    const p = placeColumn(560, 168, 0);
    expect(p).toEqual({ columns: 1, top: 168 });
  });

  it('on a low screen it takes more columns and still fits between the ceiling and the floor', () => {
    for (const [H, ceiling, floor, columns] of [[390, 168, 0, 2], [390, 8, 276, 3], [390, 8, 322, 5]] as const) {
      const p = placeColumn(H, ceiling, floor);
      expect(p.columns).toBe(columns);
      expect(p.top).toBeGreaterThanOrEqual(ceiling);
      expect(end(p)).toBeLessThanOrEqual(H - floor);
    }
  });
});
