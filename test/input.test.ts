import { describe, expect, it } from 'vitest';
import { DoubleTapDetector, DOUBLE_TAP_DISTANCE, DOUBLE_TAP_MS } from '../src/input/doubleTap';
import { MAX_PREDICT_PX, PREDICT_HORIZON_MS, extrapolate } from '../src/input/extrapolate';
import { PalmRejector, TOUCH_AFTER_PEN_MS } from '../src/input/palmRejection';
import { InputProcessor } from '../src/input/processor';
import type { InputEvent, InputPoint, PointerKind, RawPointer } from '../src/input/types';

const pt = (x: number, y: number, t: number, kind: PointerKind = 'pen', pressure = 0.5): InputPoint => ({ x, y, t, pressure, pointerType: kind });
const raw = (phase: RawPointer['phase'], id: number, kind: PointerKind, x: number, y: number, t: number): RawPointer => ({
  phase,
  id,
  pointerType: kind,
  points: [pt(x, y, t, kind)],
  t,
});
const types = (evs: InputEvent[]) => evs.map((e) => e.type);

describe('PalmRejector', () => {
  it('blocks touch while the pen is down and for 300 ms after it lifts', () => {
    const p = new PalmRejector();
    expect(p.touchAllowed(0)).toBe(true);
    p.penDown();
    expect(p.touchAllowed(10_000)).toBe(false);
    p.penUp(1000);
    expect(p.touchAllowed(1000)).toBe(false);
    expect(p.touchAllowed(1000 + TOUCH_AFTER_PEN_MS - 1)).toBe(false);
    expect(p.touchAllowed(1000 + TOUCH_AFTER_PEN_MS)).toBe(true);
    expect(TOUCH_AFTER_PEN_MS).toBe(300);
  });
});

describe('DoubleTapDetector', () => {
  const tap = (x: number, y: number, downT: number, upT = downT + 60) => ({ x, y, downT, upT });

  it('two taps ≤ 300 ms and ≤ 30 px apart', () => {
    const d = new DoubleTapDetector();
    expect(d.tap(tap(100, 100, 0, 80))).toBe(false);
    expect(d.tap(tap(100 + DOUBLE_TAP_DISTANCE, 100, 80 + DOUBLE_TAP_MS))).toBe(true);
  });

  it('too slow', () => {
    const d = new DoubleTapDetector();
    d.tap(tap(100, 100, 0, 80));
    expect(d.tap(tap(100, 100, 80 + DOUBLE_TAP_MS + 1))).toBe(false);
  });

  it('too far', () => {
    const d = new DoubleTapDetector();
    d.tap(tap(100, 100, 0, 80));
    expect(d.tap(tap(100 + 25, 100 + 20, 150))).toBe(false); // 32 px
  });

  it('a triple tap gives one double-tap; the third tap starts a new pair', () => {
    const d = new DoubleTapDetector();
    expect(d.tap(tap(0, 0, 0))).toBe(false);
    expect(d.tap(tap(0, 0, 150))).toBe(true);
    expect(d.tap(tap(0, 0, 300))).toBe(false);
    expect(d.tap(tap(0, 0, 450))).toBe(true);
  });

  it('the late second tap becomes the first tap of a new pair', () => {
    const d = new DoubleTapDetector();
    d.tap(tap(0, 0, 0, 50));
    expect(d.tap(tap(0, 0, 1000, 1050))).toBe(false);
    expect(d.tap(tap(0, 0, 1200))).toBe(true);
  });
});

describe('extrapolate', () => {
  it('linear prediction ≤ one frame ahead', () => {
    const h = [pt(0, 0, 0), pt(4, 2, 8), pt(8, 4, 16)];
    const [p] = extrapolate(h);
    expect(PREDICT_HORIZON_MS).toBeLessThanOrEqual(1000 / 60);
    expect(p!.t).toBe(16 + PREDICT_HORIZON_MS);
    expect(p!.x).toBeCloseTo(8 + 0.5 * PREDICT_HORIZON_MS, 9);
    expect(p!.y).toBeCloseTo(4 + 0.25 * PREDICT_HORIZON_MS, 9);
  });

  it('caps the horizon even if asked for more', () => {
    const [p] = extrapolate([pt(0, 0, 0), pt(1, 0, 1)], 100);
    expect(p!.t).toBe(1 + PREDICT_HORIZON_MS);
  });

  it('caps the predicted distance', () => {
    const [p] = extrapolate([pt(0, 0, 0), pt(100, 0, 1)]);
    expect(p!.x).toBeCloseTo(100 + MAX_PREDICT_PX, 9);
  });

  it('no prediction without motion or history', () => {
    expect(extrapolate([pt(0, 0, 0)])).toEqual([]);
    expect(extrapolate([pt(0, 0, 0), pt(0, 0, 8)])).toEqual([]);
    expect(extrapolate([pt(0, 0, 5), pt(1, 1, 5)])).toEqual([]);
  });
});

describe('InputProcessor: pen', () => {
  it('pen down/move/up with coalesced points and a prediction', () => {
    const ip = new InputProcessor();
    expect(types(ip.handle(raw('down', 1, 'pen', 0, 0, 0)))).toEqual(['penDown']);
    const evs = ip.handle({ phase: 'move', id: 1, pointerType: 'pen', points: [pt(2, 0, 4), pt(4, 0, 8)], t: 8 });
    expect(evs).toHaveLength(1);
    const mv = evs[0] as Extract<InputEvent, { type: 'penMove' }>;
    expect(mv.points.map((p) => p.x)).toEqual([2, 4]);
    expect(mv.predicted).toHaveLength(1);
    expect(mv.predicted[0]!.x).toBeGreaterThan(4);
    expect(types(ip.handle(raw('up', 1, 'pen', 4, 0, 12)))).toEqual(['penUp']);
  });

  it('hover moves and a second pen are ignored', () => {
    const ip = new InputProcessor();
    expect(ip.handle(raw('move', 1, 'mouse', 5, 5, 0))).toEqual([]);
    ip.handle(raw('down', 1, 'pen', 0, 0, 0));
    expect(ip.handle(raw('down', 2, 'pen', 9, 9, 1))).toEqual([]);
    expect(ip.handle(raw('move', 2, 'pen', 9, 9, 2))).toEqual([]);
  });
});

describe('InputProcessor: palm rejection', () => {
  it('touch is ignored while the pen is down and 300 ms after', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 1, 'pen', 0, 0, 0));
    expect(ip.handle(raw('down', 10, 'touch', 100, 100, 5))).toEqual([]);
    expect(ip.handle(raw('move', 10, 'touch', 300, 300, 10))).toEqual([]);
    ip.handle(raw('up', 1, 'pen', 0, 0, 100));
    // The palm that landed during the stroke stays ignored after the pen lifts.
    expect(ip.handle(raw('move', 10, 'touch', 500, 500, 600))).toEqual([]);
    expect(ip.handle(raw('up', 10, 'touch', 500, 500, 700))).toEqual([]);
    // A new touch within 300 ms after pen up is ignored...
    expect(ip.handle(raw('down', 11, 'touch', 0, 0, 399))).toEqual([]);
    expect(ip.handle(raw('move', 11, 'touch', 50, 0, 410))).toEqual([]);
    ip.handle(raw('up', 11, 'touch', 50, 0, 420));
    // ...and accepted from 300 ms on.
    expect(ip.handle(raw('down', 12, 'touch', 0, 0, 400))).toEqual([]);
    expect(types(ip.handle(raw('move', 12, 'touch', 50, 0, 410)))).toEqual(['gestureStart', 'pan']);
  });

  it('pen down cancels a gesture the palm already started', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    expect(types(ip.handle(raw('move', 10, 'touch', 130, 100, 10)))).toEqual(['gestureStart', 'pan']);
    expect(types(ip.handle(raw('down', 1, 'pen', 0, 0, 20)))).toEqual(['gestureCancel', 'penDown']);
    expect(ip.handle(raw('move', 10, 'touch', 200, 100, 30))).toEqual([]);
    expect(ip.handle(raw('up', 10, 'touch', 200, 100, 40))).toEqual([]);
  });

  it('pen down drops a pending tap so palm + tap cannot form a double-tap', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    ip.handle(raw('up', 10, 'touch', 100, 100, 50));
    ip.handle(raw('down', 1, 'pen', 0, 0, 60));
    ip.handle(raw('up', 1, 'pen', 0, 0, 70));
    ip.handle(raw('down', 11, 'touch', 100, 100, 380));
    expect(types(ip.handle(raw('up', 11, 'touch', 100, 100, 400)))).toEqual(['tap']);
  });
});

describe('InputProcessor: gestures', () => {
  it('one finger: pan starts after the tap slop, first delta includes the slop', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    expect(ip.handle(raw('move', 10, 'touch', 105, 100, 10))).toEqual([]);
    const evs = ip.handle(raw('move', 10, 'touch', 120, 90, 20));
    expect(evs).toEqual([{ type: 'gestureStart' }, { type: 'pan', dx: 20, dy: -10 }]);
    expect(ip.handle(raw('move', 10, 'touch', 125, 90, 30))).toEqual([{ type: 'pan', dx: 5, dy: 0 }]);
    expect(types(ip.handle(raw('up', 10, 'touch', 125, 90, 40)))).toEqual(['gestureEnd']);
  });

  it('two fingers: pinch with previous and current positions, then pan with the remaining finger', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    expect(types(ip.handle(raw('down', 11, 'touch', 200, 100, 5)))).toEqual(['gestureStart']);
    const [e] = ip.handle(raw('move', 11, 'touch', 250, 100, 10));
    expect(e).toEqual({ type: 'pinch', prevA: { x: 100, y: 100 }, prevB: { x: 200, y: 100 }, curA: { x: 100, y: 100 }, curB: { x: 250, y: 100 } });
    expect(ip.handle(raw('up', 11, 'touch', 250, 100, 20))).toEqual([]);
    expect(ip.handle(raw('move', 10, 'touch', 103, 100, 30))).toEqual([{ type: 'pan', dx: 3, dy: 0 }]);
    expect(types(ip.handle(raw('up', 10, 'touch', 103, 100, 40)))).toEqual(['gestureEnd']);
  });

  it('a third finger is ignored', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 0, 0, 0));
    ip.handle(raw('down', 11, 'touch', 100, 0, 1));
    expect(ip.handle(raw('down', 12, 'touch', 50, 50, 2))).toEqual([]);
    expect(ip.handle(raw('move', 12, 'touch', 80, 80, 3))).toEqual([]);
  });

  it('a finger tap goes out at once, the second one of a pair as the double-tap only', () => {
    const ip = new InputProcessor();
    expect(ip.handle(raw('down', 10, 'touch', 100, 100, 0))).toEqual([]);
    expect(ip.handle(raw('up', 10, 'touch', 102, 101, 60))).toEqual([{ type: 'tap', x: 100, y: 100 }]);
    ip.handle(raw('down', 11, 'touch', 110, 105, 200));
    expect(ip.handle(raw('up', 11, 'touch', 110, 105, 260))).toEqual([{ type: 'doubleTap', x: 110, y: 105 }]);
  });

  it('a pan or a pinch is not a tap', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    ip.handle(raw('up', 10, 'touch', 100, 100, 50));
    ip.handle(raw('down', 11, 'touch', 100, 100, 100));
    ip.handle(raw('move', 11, 'touch', 130, 100, 120));
    expect(types(ip.handle(raw('up', 11, 'touch', 130, 100, 150)))).toEqual(['gestureEnd']);

    const ip2 = new InputProcessor();
    ip2.handle(raw('down', 10, 'touch', 100, 100, 0));
    ip2.handle(raw('up', 10, 'touch', 100, 100, 50));
    ip2.handle(raw('down', 11, 'touch', 100, 100, 100));
    ip2.handle(raw('down', 12, 'touch', 160, 100, 105));
    ip2.handle(raw('up', 12, 'touch', 160, 100, 120));
    expect(types(ip2.handle(raw('up', 11, 'touch', 100, 100, 130)))).toEqual(['gestureEnd']);
  });

  it('no tap: a cancelled touch, two fingers that did not move, the mouse', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    expect(ip.handle(raw('cancel', 10, 'touch', 100, 100, 50))).toEqual([]);

    ip.handle(raw('down', 11, 'touch', 100, 100, 1000));
    ip.handle(raw('down', 12, 'touch', 160, 100, 1005));
    expect(ip.handle(raw('up', 11, 'touch', 100, 100, 1050))).toEqual([]);
    expect(types(ip.handle(raw('up', 12, 'touch', 160, 100, 1060)))).toEqual(['gestureEnd']);

    ip.handle(raw('down', 1, 'mouse', 100, 100, 2000));
    expect(types(ip.handle(raw('up', 1, 'mouse', 100, 100, 2050)))).toEqual(['penUp']);
  });

  it('a long press is not a tap', () => {
    const ip = new InputProcessor();
    ip.handle(raw('down', 10, 'touch', 100, 100, 0));
    ip.handle(raw('up', 10, 'touch', 100, 100, 50));
    ip.handle(raw('down', 11, 'touch', 100, 100, 100));
    expect(ip.handle(raw('up', 11, 'touch', 100, 100, 600))).toEqual([]);
  });
});
