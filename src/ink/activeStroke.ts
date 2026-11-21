// Stroke being drawn. Real points are kept; predicted (extrapolated) points are
// only for the active-stroke layer and never become part of the finished stroke.

import { chooseQuantStep, widthToLocal, type InkPoint, type Stroke } from './stroke';

export interface ActiveStrokeStyle {
  tool: number;
  color: number;
  /** Width in screen pixels at drawing time. */
  widthPx: number;
}

export class ActiveStroke {
  private readonly real: InkPoint[] = [];
  private predicted: InkPoint[] = [];
  private t0: number | undefined;

  /**
   * @param scale screen pixels per local unit while drawing (camera is frozen while the pen is down)
   */
  constructor(
    readonly style: ActiveStrokeStyle,
    readonly scale: number,
  ) {}

  /** Adds real points (local coords, absolute event time `t`). Drops the previous prediction. */
  add(points: readonly InkPoint[]): void {
    for (const p of points) {
      if (this.t0 === undefined) this.t0 = p.t;
      this.real.push({ ...p, t: p.t - this.t0 });
    }
    this.predicted = [];
  }

  /** Replaces the prediction (local coords). */
  predict(points: readonly InkPoint[]): void {
    const t0 = this.t0 ?? 0;
    this.predicted = points.map((p) => ({ ...p, t: p.t - t0 }));
  }

  get realCount(): number {
    return this.real.length;
  }

  /** What the active layer draws: real points followed by the current prediction. */
  renderPoints(): readonly InkPoint[] {
    return this.predicted.length ? this.real.concat(this.predicted) : this.real;
  }

  /** Finished stroke: real points only; quantStep and width chosen for the drawing scale. */
  finish(): Stroke | null {
    if (this.real.length === 0) return null;
    return {
      tool: this.style.tool,
      color: this.style.color,
      width: widthToLocal(this.style.widthPx, this.scale),
      quantStep: chooseQuantStep(this.scale),
      points: this.real.slice(),
    };
  }
}
