// Queue of frames for the relay (step 9.3, Р-9.1): the frames wait in the memory of the page and go out one
// after another, in the order they were taken. Without a network (or when the relay hiccups: RelayError.retryable)
// the frame at the head waits and goes again — after a growing pause, or at once when the browser says the network
// is back ("online") — and the frames behind it wait for it, so the order is kept. An error that repeating cannot
// help (the frame is too big, the show is over, the secret is wrong…) takes the frame out and reports it: the
// frames behind it go on. The queue lives in memory only: a frame that did not get through before the page is closed is lost.

import { RelayError } from './relayClient';

export interface QueuedFrame {
  blob: Blob;
  /** When the author's hold of the send button ended (the clock of `tick`): the time to the answer of the relay is counted from it. */
  pressedAt: number;
}

export interface QueueEnv {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Calls `fn` when the network comes back; returns the function that stops listening. */
  onOnline(fn: () => void): () => void;
}

export interface QueueHandlers {
  /** One attempt to send a frame. */
  send(frame: QueuedFrame): Promise<{ n: number; t: number }>;
  /** The relay took the frame (`attempts`: how many tries it needed). */
  sent(frame: QueuedFrame, answer: { n: number; t: number }, attempts: number): void;
  /** The frame was taken out of the queue without being sent: the error is not one that repeating helps. */
  dropped(frame: QueuedFrame, error: unknown): void;
  /** The number of waiting frames or the state changed. */
  changed(): void;
}

/** Frames the queue holds; the next one is refused (an iPad that is offline for long must not fill its memory with PNGs). */
export const QUEUE_MAX = 20;
/** Pauses before the 2nd, 3rd… attempt, ms (the last one repeats). */
export const RETRY_MS: readonly number[] = [2000, 4000, 8000, 16000, 30000];

export type QueueState = 'idle' | 'sending' | 'waiting';

export class FrameQueue {
  private items: QueuedFrame[] = [];
  private phase: QueueState = 'idle';
  /** Bumped by clear(): what a running pump still has in hand is forgotten. */
  private epoch = 0;
  private running = false;
  private wake: (() => void) | null = null;

  constructor(
    private readonly handlers: QueueHandlers,
    private readonly env: QueueEnv,
  ) {}

  /** Frames not delivered yet: the one being sent and the ones waiting. */
  get length(): number {
    return this.items.length;
  }

  /** `waiting`: the frame at the head did not get through and will be tried again. */
  get state(): QueueState {
    return this.phase;
  }

  /** Puts the frame at the end; false when the queue is full (the frame is not taken). */
  enqueue(frame: QueuedFrame): boolean {
    if (this.items.length >= QUEUE_MAX) return false;
    this.items.push(frame);
    this.handlers.changed();
    void this.pump();
    return true;
  }

  /** Forgets the waiting frames (the show is over); returns how many there were. The answer to a frame in flight is ignored. */
  clear(): number {
    const n = this.items.length;
    this.items = [];
    this.epoch++;
    this.running = false;
    this.phase = 'idle';
    this.wake?.();
    if (n > 0) this.handlers.changed();
    return n;
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const epoch = this.epoch;
    let attempt = 0;
    while (this.epoch === epoch && this.items.length > 0) {
      const frame = this.items[0]!;
      this.setPhase('sending');
      let answer: { n: number; t: number } | undefined;
      let error: unknown;
      try {
        answer = await this.handlers.send(frame);
      } catch (e) {
        error = e ?? new Error('send failed');
      }
      if (this.epoch !== epoch) return; // cleared meanwhile
      if (answer) {
        this.items.shift();
        attempt++;
        this.handlers.sent(frame, answer, attempt);
        attempt = 0;
      } else if (error instanceof RelayError && error.retryable) {
        this.setPhase('waiting');
        await this.pause(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!);
        attempt++;
      } else {
        this.items.shift();
        attempt = 0;
        this.handlers.dropped(frame, error);
      }
    }
    if (this.epoch === epoch) {
      this.running = false;
      this.setPhase('idle');
    }
  }

  private setPhase(p: QueueState): void {
    if (this.phase === p) return;
    this.phase = p;
    this.handlers.changed();
  }

  /** Waits `ms`, or until the network comes back, or until clear(). */
  private pause(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.env.clearTimeout(timer);
        off();
        if (this.wake === finish) this.wake = null;
        resolve();
      };
      const timer = this.env.setTimeout(finish, ms);
      const off = this.env.onOnline(finish);
      this.wake = finish;
    });
  }
}

/** The timers and the "online" event of the browser. */
export const browserQueueEnv: QueueEnv = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  onOnline: (fn) => {
    window.addEventListener('online', fn);
    return () => window.removeEventListener('online', fn);
  },
};
