// Diagnostic counters for manual checks on the iPad (step 0, item 7).

import type { RawPointer } from '../input/types';

export interface Summary {
  mean: number;
  p95: number;
  n: number;
}

/** Mean and 95th percentile (nearest-rank) of the samples. */
export function summarize(samples: readonly number[]): Summary {
  const n = samples.length;
  if (n === 0) return { mean: NaN, p95: NaN, n: 0 };
  const sorted = samples.slice().sort((a, b) => a - b);
  const mean = sorted.reduce((s, v) => s + v, 0) / n;
  const p95 = sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)]!;
  return { mean, p95, n };
}

const WINDOW = 300;

function pushBounded(arr: number[], v: number, max = WINDOW): void {
  arr.push(v);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

export class Diagnostics {
  pointerType = '—';
  pressure = NaN;
  tiltX: number | undefined;
  tiltY: number | undefined;
  coalescedSupported = false;

  private coalescedCounts: number[] = [];
  private penEventTimes: number[] = [];
  private pendingEventTimes: number[] = [];
  private eventToFrame: number[] = [];
  private frameTimes: number[] = [];

  onRaw(raw: RawPointer, coalescedSupported: boolean): void {
    this.coalescedSupported = coalescedSupported;
    this.pointerType = raw.pointerType;
    const last = raw.points[raw.points.length - 1]!;
    this.pressure = last.pressure;
    this.tiltX = last.tiltX;
    this.tiltY = last.tiltY;
    if (raw.pointerType !== 'touch' && raw.phase === 'move') {
      pushBounded(this.coalescedCounts, raw.points.length);
      pushBounded(this.penEventTimes, raw.t);
      pushBounded(this.pendingEventTimes, raw.t);
    }
  }

  /** Call at the start of every animation frame with performance.now(). */
  onFrame(now: number): void {
    for (const t of this.pendingEventTimes) pushBounded(this.eventToFrame, now - t);
    this.pendingEventTimes = [];
    pushBounded(this.frameTimes, now, 240);
  }

  fps(now: number): number {
    const recent = this.frameTimes.filter((t) => now - t <= 1000);
    return recent.length;
  }

  penRate(now: number): number {
    return this.penEventTimes.filter((t) => now - t <= 1000).length;
  }

  avgCoalesced(): number {
    const n = this.coalescedCounts.length;
    return n ? this.coalescedCounts.reduce((a, b) => a + b, 0) / n : NaN;
  }

  eventToFrameSummary(): Summary {
    return summarize(this.eventToFrame);
  }
}
