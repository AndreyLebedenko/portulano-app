// Input state machine: normalized pointer events → pen stroke events and touch
// gestures, with palm rejection, tap, double-tap and extrapolation. Pure, no DOM.

import { DoubleTapDetector, TAP_SLOP, isTap } from './doubleTap';
import { extrapolate } from './extrapolate';
import { PalmRejector } from './palmRejection';
import type { InputEvent, InputPoint, RawPointer } from './types';

/** Pen samples older than this (relative to the newest) are dropped from the prediction history. */
const HISTORY_MS = 100;

interface Touch {
  startX: number;
  startY: number;
  startT: number;
  /** current position */
  x: number;
  y: number;
  /** position already reported in pan/pinch events */
  ex: number;
  ey: number;
  maxMoved: number;
}

export class InputProcessor {
  readonly palm = new PalmRejector();
  private readonly dbl = new DoubleTapDetector();

  private penId: number | null = null;
  private penHistory: InputPoint[] = [];

  private readonly touches = new Map<number, Touch>();
  private readonly ignored = new Set<number>();
  private gestureActive = false;
  /** Two fingers were down at some point of the current touch sequence (no tap then). */
  private multi = false;
  private panning = false;

  /** Is the pen currently down? */
  get penDown(): boolean {
    return this.penId !== null;
  }

  handle(raw: RawPointer): InputEvent[] {
    if (raw.points.length === 0) return [];
    return raw.pointerType === 'touch' ? this.handleTouch(raw) : this.handlePen(raw);
  }

  // ---- pen (and mouse, which plays the pen's role) ----

  private handlePen(raw: RawPointer): InputEvent[] {
    const out: InputEvent[] = [];
    switch (raw.phase) {
      case 'down': {
        if (this.penId !== null) return out; // second pen pointer: ignore
        this.penId = raw.id;
        this.palm.penDown();
        this.dbl.reset();
        if (this.touches.size > 0 || this.gestureActive) {
          // Palm (or fingers) already on screen: cancel what they started.
          for (const id of this.touches.keys()) this.ignored.add(id);
          this.touches.clear();
          if (this.gestureActive) out.push({ type: 'gestureCancel' });
          this.resetTouchSequence();
        }
        this.penHistory = raw.points.slice();
        out.push({ type: 'penDown', points: raw.points });
        return out;
      }
      case 'move': {
        if (raw.id !== this.penId) return out; // hover, or a second pen
        this.penHistory.push(...raw.points);
        const newest = this.penHistory[this.penHistory.length - 1]!.t;
        let drop = 0;
        while (drop < this.penHistory.length - 2 && newest - this.penHistory[drop]!.t > HISTORY_MS) drop++;
        if (drop) this.penHistory.splice(0, drop);
        out.push({ type: 'penMove', points: raw.points, predicted: extrapolate(this.penHistory) });
        return out;
      }
      case 'up':
      case 'cancel': {
        if (raw.id !== this.penId) return out;
        this.penId = null;
        this.penHistory = [];
        this.palm.penUp(raw.t);
        out.push({ type: 'penUp' });
        return out;
      }
    }
  }

  // ---- touch ----

  private resetTouchSequence(): void {
    this.gestureActive = false;
    this.multi = false;
    this.panning = false;
  }

  private handleTouch(raw: RawPointer): InputEvent[] {
    const out: InputEvent[] = [];
    const p = raw.points[raw.points.length - 1]!;
    switch (raw.phase) {
      case 'down': {
        if (this.penId !== null || !this.palm.touchAllowed(raw.t) || this.touches.size >= 2) {
          this.ignored.add(raw.id);
          return out;
        }
        if (this.touches.size === 0) this.resetTouchSequence();
        this.touches.set(raw.id, { startX: p.x, startY: p.y, startT: raw.t, x: p.x, y: p.y, ex: p.x, ey: p.y, maxMoved: 0 });
        if (this.touches.size === 2) {
          this.multi = true;
          if (!this.gestureActive) {
            this.gestureActive = true;
            out.push({ type: 'gestureStart' });
          }
          for (const t of this.touches.values()) {
            t.ex = t.x;
            t.ey = t.y;
          }
        }
        return out;
      }
      case 'move': {
        const t = this.touches.get(raw.id);
        if (!t) return out;
        t.x = p.x;
        t.y = p.y;
        t.maxMoved = Math.max(t.maxMoved, Math.hypot(p.x - t.startX, p.y - t.startY));
        if (this.touches.size === 2) {
          const [a, b] = [...this.touches.values()] as [Touch, Touch];
          out.push({
            type: 'pinch',
            prevA: { x: a.ex, y: a.ey },
            prevB: { x: b.ex, y: b.ey },
            curA: { x: a.x, y: a.y },
            curB: { x: b.x, y: b.y },
          });
          a.ex = a.x;
          a.ey = a.y;
          b.ex = b.x;
          b.ey = b.y;
          return out;
        }
        if (!this.panning && (t.maxMoved > TAP_SLOP || this.multi)) {
          this.panning = true;
          if (!this.gestureActive) {
            this.gestureActive = true;
            out.push({ type: 'gestureStart' });
          }
        }
        if (this.panning) {
          const dx = t.x - t.ex;
          const dy = t.y - t.ey;
          t.ex = t.x;
          t.ey = t.y;
          if (dx !== 0 || dy !== 0) out.push({ type: 'pan', dx, dy });
        }
        return out;
      }
      case 'up':
      case 'cancel': {
        if (this.ignored.delete(raw.id)) return out;
        const t = this.touches.get(raw.id);
        if (!t) return out;
        this.touches.delete(raw.id);
        if (this.touches.size === 1) {
          // Pinch → pan with the remaining finger, from where it is now.
          const rest = [...this.touches.values()][0]!;
          rest.ex = rest.x;
          rest.ey = rest.y;
          this.panning = true;
          return out;
        }
        if (this.gestureActive) {
          out.push({ type: 'gestureEnd' });
        } else if (raw.phase === 'up' && !this.multi && isTap(t.maxMoved, raw.t - t.startT)) {
          // The first tap of a pair goes out at once; the second one goes out as the double-tap only.
          const second = this.dbl.tap({ x: t.startX, y: t.startY, downT: t.startT, upT: raw.t });
          out.push({ type: second ? 'doubleTap' : 'tap', x: t.startX, y: t.startY });
        }
        this.resetTouchSequence();
        return out;
      }
    }
  }
}
