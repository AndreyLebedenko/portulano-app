// Platform-neutral input stream (Р-4.5). Only src/input/dom.ts sees raw Pointer Events.

export type PointerKind = 'pen' | 'touch' | 'mouse';

/** A point in SCREEN (CSS px, relative to the work area) coordinates. */
export interface InputPoint {
  x: number;
  y: number;
  /** 0..1, normalized. */
  pressure: number;
  /** Degrees −90..90; only for pens that report tilt. */
  tiltX?: number;
  tiltY?: number;
  /** Event timestamp, ms (same clock as performance.now()). */
  t: number;
  pointerType: PointerKind;
}

/** One normalized pointer event; `points` holds the coalesced samples (≥ 1), last = the event itself. */
export interface RawPointer {
  phase: 'down' | 'move' | 'up' | 'cancel';
  id: number;
  pointerType: PointerKind;
  points: InputPoint[];
  t: number;
}

export interface ScreenPos {
  x: number;
  y: number;
}

export type InputEvent =
  | { type: 'penDown'; points: InputPoint[] }
  | { type: 'penMove'; points: InputPoint[]; predicted: InputPoint[] }
  /** Pen lifted. The pointerup sample itself is not used: it repeats the last position, often with pressure 0. */
  | { type: 'penUp' }
  /** A touch gesture (pan/pinch) began: the receiver may snapshot its camera. */
  | { type: 'gestureStart' }
  | { type: 'pan'; dx: number; dy: number }
  | { type: 'pinch'; prevA: ScreenPos; prevB: ScreenPos; curA: ScreenPos; curB: ScreenPos }
  | { type: 'gestureEnd' }
  /** The gesture was cancelled by palm rejection: the receiver should undo its effect. */
  | { type: 'gestureCancel' }
  /** A finger tap (screen point where the finger went down); the second tap of a double-tap is `doubleTap` instead. */
  | { type: 'tap'; x: number; y: number }
  | { type: 'doubleTap'; x: number; y: number };
