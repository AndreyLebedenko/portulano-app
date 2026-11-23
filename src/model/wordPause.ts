// The pause that ends a handwritten word in the input zone (Р-5.4, М-12): strokes
// collect while the pen keeps coming back; WORD_PAUSE_MS after the last pen-up
// with no new touch of the zone, all collected strokes become one word. A touch
// before the pause ends continues the same word. Timers are injected (tests).
// A stroke that `endsPass` (the space dash, step 3.3) ends the pass at its pen-up,
// without waiting for the pause. One pass may hold several words (wordSplit.ts).

import type { Stroke } from '../ink/stroke';

/** Pause after the pen leaves the zone that ends a word, ms (Р-5.4: 600–800 ms). */
export const WORD_PAUSE_MS = 700;

export interface Timers {
  set(f: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const browserTimers: Timers = {
  set: (f, ms) => setTimeout(f, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class WordPause {
  private _strokes: Stroke[] = [];
  private timer: unknown = null;
  private penIsDown = false;

  constructor(
    private readonly onWord: (strokes: Stroke[]) => void,
    private readonly timers: Timers = browserTimers,
    readonly pauseMs = WORD_PAUSE_MS,
    private readonly endsPass: (s: Stroke) => boolean = () => false,
  ) {}

  /** Strokes of the word being written (not yet a word). */
  get strokes(): readonly Stroke[] {
    return this._strokes;
  }

  get pending(): boolean {
    return this._strokes.length > 0 || this.penIsDown;
  }

  /** The pen touched the zone: the pause is interrupted, the word continues. */
  penDown(): void {
    this.penIsDown = true;
    this.stopTimer();
  }

  /** The pen left the zone; `stroke` is what it drew (null: nothing). The pause starts. */
  penUp(stroke: Stroke | null): void {
    this.penIsDown = false;
    if (stroke) this._strokes.push(stroke);
    this.stopTimer();
    if (stroke && this.endsPass(stroke)) this.flush();
    else if (this._strokes.length > 0) this.timer = this.timers.set(() => this.flush(), this.pauseMs);
  }

  /** Ends the word now (leaving focus, undo): the collected strokes become a word. */
  flush(): void {
    this.stopTimer();
    const s = this._strokes;
    this._strokes = [];
    if (s.length > 0) this.onWord(s);
  }

  /** Drops the collected strokes (page switch). */
  discard(): void {
    this.stopTimer();
    this._strokes = [];
    this.penIsDown = false;
  }

  private stopTimer(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
  }
}
