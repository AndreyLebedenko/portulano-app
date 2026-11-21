// The only module that touches raw Pointer Events (Р-4.5): normalizes them into
// RawPointer records and feeds the pure InputProcessor. Also suppresses iPadOS
// system gestures on the work area (Р-5.2, М-17).

import { InputProcessor } from './processor';
import type { InputEvent, InputPoint, PointerKind, RawPointer } from './types';

export interface InputLayerHooks {
  /** Normalized events for the app. */
  onEvent(e: InputEvent): void;
  /** Every raw pointer record, for diagnostics. `coalescedSupported` says whether getCoalescedEvents exists. */
  onRaw?(raw: RawPointer, coalescedSupported: boolean): void;
}

export const coalescedSupported =
  typeof PointerEvent !== 'undefined' && typeof PointerEvent.prototype.getCoalescedEvents === 'function';

function kindOf(e: PointerEvent): PointerKind {
  return e.pointerType === 'pen' ? 'pen' : e.pointerType === 'touch' ? 'touch' : 'mouse';
}

function normalize(e: PointerEvent, kind: PointerKind, originX: number, originY: number): InputPoint {
  let pressure: number;
  if (kind === 'mouse') pressure = e.buttons ? 0.5 : 0;
  else pressure = Number.isFinite(e.pressure) ? Math.min(1, Math.max(0, e.pressure)) : 0.5;
  const p: InputPoint = { x: e.clientX - originX, y: e.clientY - originY, pressure, t: e.timeStamp, pointerType: kind };
  if (kind === 'pen' && Number.isFinite(e.tiltX) && Number.isFinite(e.tiltY)) {
    p.tiltX = e.tiltX;
    p.tiltY = e.tiltY;
  }
  return p;
}

export class InputLayer {
  readonly processor = new InputProcessor();
  private originX = 0;
  private originY = 0;
  private readonly abort = new AbortController();

  constructor(
    private readonly el: HTMLElement,
    private readonly hooks: InputLayerHooks,
  ) {
    const opts = { signal: this.abort.signal } as const;
    const handler = (phase: RawPointer['phase']) => (e: PointerEvent) => this.onPointer(e, phase);
    el.addEventListener('pointerdown', handler('down'), opts);
    el.addEventListener('pointermove', handler('move'), opts);
    el.addEventListener('pointerup', handler('up'), opts);
    el.addEventListener('pointercancel', handler('cancel'), opts);
    this.updateOrigin();
    window.addEventListener('resize', () => this.updateOrigin(), opts);
    suppressSystemGestures(el, this.abort.signal);
  }

  updateOrigin(): void {
    const r = this.el.getBoundingClientRect();
    this.originX = r.left;
    this.originY = r.top;
  }

  destroy(): void {
    this.abort.abort();
  }

  private onPointer(e: PointerEvent, phase: RawPointer['phase']): void {
    const kind = kindOf(e);
    if (phase === 'down') {
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic events have no active pointer to capture */
      }
    }
    let samples: PointerEvent[] = [e];
    if (phase === 'move' && coalescedSupported) {
      const c = e.getCoalescedEvents();
      if (c.length > 0) samples = c;
    }
    const raw: RawPointer = {
      phase,
      id: e.pointerId,
      pointerType: kind,
      points: samples.map((s) => normalize(s, kind, this.originX, this.originY)),
      t: e.timeStamp,
    };
    this.hooks.onRaw?.(raw, coalescedSupported);
    for (const ev of this.processor.handle(raw)) this.hooks.onEvent(ev);
  }
}

/**
 * Р-5.2: without these iOS shows the magnifier/selection on long press, zooms on
 * double-tap and pinch, and opens callouts. CSS (touch-action etc.) is in style.css.
 */
export function suppressSystemGestures(el: HTMLElement, signal: AbortSignal): void {
  const prevent = (e: Event) => e.preventDefault();
  const active = { passive: false, signal } as const;
  el.addEventListener('touchstart', prevent, active);
  el.addEventListener('touchmove', prevent, active);
  el.addEventListener('dblclick', prevent, active);
  el.addEventListener('contextmenu', prevent, active);
  el.addEventListener('selectstart', prevent, active);
  // Safari-only gesture events; the page must never be zoomed by the browser.
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(type, prevent, active);
  }
  // Double-tap zoom can also be triggered on the overlay UI; block dblclick everywhere.
  document.addEventListener('dblclick', prevent, active);
}
