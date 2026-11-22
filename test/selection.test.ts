import { describe, expect, it } from 'vitest';
import type { Camera, Rect, Vec } from '../src/view/camera';
import { HANDLE_HIT_PX, SIDE_HANDLE_MIN_PX, handlePoints, selectTarget } from '../src/view/selection';

const sel: Rect = { x: 100, y: 200, w: 640, h: 420 };
const other: Rect = { x: 1000, y: 200, w: 300, h: 300 };
const inRect = (r: Rect, p: Vec) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
/** Blocks: the selected one and another one; hit returns a name. */
const hit = (p: Vec) => (inRect(sel, p) ? 'sel' : inRect(other, p) ? 'other' : undefined);
const screenOf = (cam: Camera, p: Vec): Vec => ({ x: p.x * cam.scale + cam.x, y: p.y * cam.scale + cam.y });

describe('"Выбор": target of a pen-down', () => {
  it('tolerance is at least 22 screen px', () => {
    expect(HANDLE_HIT_PX).toBeGreaterThanOrEqual(22);
  });

  for (const scale of [0.25, 1, 4]) {
    describe(`page scale ×${scale}`, () => {
      const cam: Camera = { x: 37, y: -15, scale };
      const corner = screenOf(cam, { x: sel.x + sel.w, y: sel.y + sel.h }); // se

      it('a handle is hit within the tolerance in SCREEN px, whatever the scale', () => {
        expect(selectTarget({ x: corner.x + 15, y: corner.y + 15 }, cam, sel, hit)).toEqual({ kind: 'handle', handle: 'se' }); // 21.2 px
        expect(selectTarget({ x: corner.x + HANDLE_HIT_PX, y: corner.y }, cam, sel, hit)).toEqual({ kind: 'handle', handle: 'se' });
        expect(selectTarget({ x: corner.x + HANDLE_HIT_PX + 1, y: corner.y }, cam, sel, hit)).toEqual({ kind: 'empty' });
        const nw = screenOf(cam, sel);
        expect(selectTarget({ x: nw.x - 10, y: nw.y + 10 }, cam, sel, hit)).toEqual({ kind: 'handle', handle: 'nw' });
      });

      it('inside the selected block (away from handles) → move; another block → select it; empty → deselect', () => {
        const mid = screenOf(cam, { x: sel.x + sel.w * 0.3, y: sel.y + sel.h * 0.3 });
        expect(selectTarget(mid, cam, sel, hit)).toEqual({ kind: 'inside' });
        expect(selectTarget(screenOf(cam, { x: 1100, y: 300 }), cam, sel, hit)).toEqual({ kind: 'object', obj: 'other' });
        expect(selectTarget(screenOf(cam, { x: -500, y: -500 }), cam, sel, hit)).toEqual({ kind: 'empty' });
        expect(selectTarget(mid, cam, null, hit)).toEqual({ kind: 'object', obj: 'sel' }); // nothing selected yet
      });
    });
  }

  it('side handles: hit at the middle of a side when the side is long enough on screen', () => {
    const cam: Camera = { x: 0, y: 0, scale: 1 };
    expect(selectTarget({ x: sel.x + sel.w / 2, y: sel.y - 5 }, cam, sel, hit)).toEqual({ kind: 'handle', handle: 'n' });
    expect(selectTarget({ x: sel.x - 5, y: sel.y + sel.h / 2 }, cam, sel, hit)).toEqual({ kind: 'handle', handle: 'w' });
    expect(handlePoints(sel).map((h) => h.handle)).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
  });

  it('a block small on screen keeps only corner handles, so its middle can still be grabbed', () => {
    const cam: Camera = { x: 0, y: 0, scale: 0.1 }; // 64 × 42 px on screen
    const r = { x: sel.x * 0.1, y: sel.y * 0.1, w: 64, h: 42 };
    expect(r.w).toBeLessThan(SIDE_HANDLE_MIN_PX);
    expect(handlePoints(r).map((h) => h.handle)).toEqual(['nw', 'ne', 'se', 'sw']);
    expect(selectTarget({ x: r.x + 32, y: r.y + 21 }, cam, sel, hit)).toEqual({ kind: 'inside' });
  });

  it('the nearest handle wins when several are within the tolerance', () => {
    const cam: Camera = { x: 0, y: 0, scale: 1 };
    const tiny = { x: 0, y: 0, w: 30, h: 30 };
    expect(selectTarget({ x: 28, y: 3 }, cam, tiny, () => undefined)).toEqual({ kind: 'handle', handle: 'ne' });
    expect(selectTarget({ x: 3, y: 27 }, cam, tiny, () => undefined)).toEqual({ kind: 'handle', handle: 'sw' });
  });
});
