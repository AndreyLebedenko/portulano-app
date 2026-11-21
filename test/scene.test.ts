import { describe, expect, it } from 'vitest';
import { mergeLoadedStrokes } from '../src/app/scene';
import type { Stroke } from '../src/ink/stroke';

const s = (x: number): Stroke => ({ tool: 0, color: 0, width: 1, quantStep: 1, points: [{ x, y: 0, pressure: 0.5, t: 0 }] });

describe('mergeLoadedStrokes (load finished after the user started drawing)', () => {
  it('keeps strokes drawn before loading finished, after the loaded ones', () => {
    const loaded = [s(1), s(2)];
    const drawn = [s(3)];
    expect(mergeLoadedStrokes(loaded, drawn).map((k) => k.points[0]!.x)).toEqual([1, 2, 3]);
  });

  it('nothing drawn → exactly the loaded strokes; nothing stored → the drawn strokes', () => {
    expect(mergeLoadedStrokes([s(1)], []).map((k) => k.points[0]!.x)).toEqual([1]);
    expect(mergeLoadedStrokes([], [s(5)]).map((k) => k.points[0]!.x)).toEqual([5]);
  });
});
