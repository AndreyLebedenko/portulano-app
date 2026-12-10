// Press and hold of one button (Р-9.1, the send button of the pult of the show): what starts a hold, what
// breaks it off, and that one hold fires exactly once. A frame sent to the viewers cannot be taken back, so
// nothing short of a full hold fires. Pure: the pointer and key events are handed in by showPult.ts.

/** How long the button is held until it fires, ms (Р-9.1, an assumption). */
export const HOLD_MS = 600;

export type HoldSource = 'touch' | 'pen' | 'mouse' | 'key';

export interface HoldHooks {
  /** Palm rejection (input/palmRejection.ts): may a finger that lands at `t` (event time stamp) act. */
  touchAllowed(t: number): boolean;
  /** May a hold start at all now. */
  ready(): boolean;
  /** The ring starts to fill / is emptied. */
  filling(on: boolean): void;
  /** The button was held for HOLD_MS. */
  fire(): void;
  /** Released too early. */
  hint(): void;
}

export interface HoldTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const browserTimers: HoldTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

interface Press {
  source: HoldSource;
  /** Pointer id, or the code of the key. */
  id: number;
  timer: unknown;
  /** The hold has done its work; the press is only waited out. */
  fired: boolean;
}

export class HoldGesture {
  private press: Press | null = null;

  constructor(
    private readonly hooks: HoldHooks,
    private readonly timers: HoldTimers = browserTimers,
  ) {}

  /** A finger, the pen, the mouse or a key goes down on the button. Another press meanwhile is ignored. */
  start(source: HoldSource, id: number, t: number): void {
    if (this.press) return;
    if (source === 'touch' && !this.hooks.touchAllowed(t)) return;
    if (!this.hooks.ready()) return;
    const press: Press = { source, id, timer: null, fired: false };
    this.press = press;
    press.timer = this.timers.setTimeout(() => {
      press.fired = true;
      this.hooks.filling(false);
      this.hooks.fire();
    }, HOLD_MS);
    this.hooks.filling(true);
  }

  /** The press ends on the button: before HOLD_MS that is a short press. */
  release(source: HoldSource, id: number): void {
    const p = this.press;
    if (!p || p.source !== source || p.id !== id) return;
    const short = !p.fired;
    this.drop();
    if (short) this.hooks.hint();
  }

  /** The press is lost (the pointer left the button or was cancelled): nothing fires, nothing is said. */
  cancel(source: HoldSource, id: number): void {
    const p = this.press;
    if (p && p.source === source && p.id === id) this.drop();
  }

  /** Whatever is pressed is lost (the button goes away, the app is hidden). */
  abort(): void {
    this.drop();
  }

  /** The pen landed on the sheet: a finger on the button is taken for the resting hand. The pen, the mouse and keys go on. */
  penDown(): void {
    if (this.press?.source === 'touch') this.drop();
  }

  private drop(): void {
    const p = this.press;
    if (!p) return;
    this.press = null;
    if (p.fired) return;
    this.timers.clearTimeout(p.timer);
    this.hooks.filling(false);
  }
}
