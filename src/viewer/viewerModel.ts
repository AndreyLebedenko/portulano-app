// What the viewer page shows (step 9.3, Р-9.1): the ribbon of frames, which one is open, the state of the
// connection. Pure logic, no DOM: viewer.ts draws it.
//
// The rule for a new frame (author's decision of 27.11.2026): the viewer is not interrupted.
//  - looking at the last frame: the new one takes its place on the screen;
//  - an earlier frame is open: it stays open, and "Новый кадр →" appears until the viewer goes to the last one.

export type ViewerStatus =
  /** Waiting for the first answer of the relay, or for the live channel. */
  | 'connecting'
  /** The ribbon is up to date and follows the show. */
  | 'live'
  /** The relay cannot be reached: the page keeps trying. */
  | 'offline'
  /** The author ended the show (or it expired): the ribbon is cleared. */
  | 'ended'
  /** There is no such show (a wrong link, or it ended before the viewer came). */
  | 'not_found'
  /** The page cannot work (no relay address in the build). */
  | 'error';

export interface ViewerFrame {
  n: number;
  t: number;
}

export class ViewerModel {
  frames: ViewerFrame[] = [];
  status: ViewerStatus = 'connecting';
  /** Number of the frame on the screen; null while there are no frames. */
  selected: number | null = null;
  /** A frame came while an earlier one is open. */
  hasNew = false;
  private readonly listeners = new Set<() => void>();

  /** Calls `fn` after every change; returns the function that stops it. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of [...this.listeners]) fn();
  }

  get last(): number | null {
    return this.frames.length ? this.frames[this.frames.length - 1]!.n : null;
  }

  /** The show is over for this page: nothing but the message changes it any more. */
  get over(): boolean {
    return this.status === 'ended' || this.status === 'not_found' || this.status === 'error';
  }

  setStatus(s: ViewerStatus): void {
    if (this.over || this.status === s) return;
    this.status = s;
    this.changed();
  }

  /** The frames the show has at the moment of connecting (the whole ribbon from its start): the last one is opened. */
  replace(frames: readonly ViewerFrame[]): void {
    if (this.over) return;
    this.frames = [...frames].sort((a, b) => a.n - b.n);
    this.selected = this.last;
    this.hasNew = false;
    this.changed();
  }

  /** A new frame at the end of the ribbon (a frame already known is ignored). */
  add(frame: ViewerFrame): void {
    if (this.over) return;
    const last = this.last;
    if (last !== null && frame.n <= last) return;
    const following = this.selected === null || this.selected === last;
    this.frames.push(frame);
    if (following) {
      this.selected = frame.n;
      this.hasNew = false;
    } else {
      this.hasNew = true;
    }
    this.changed();
  }

  /** The viewer taps a frame of the ribbon. */
  select(n: number): void {
    if (this.over || this.selected === n || !this.frames.some((f) => f.n === n)) return;
    this.selected = n;
    if (n === this.last) this.hasNew = false;
    this.changed();
  }

  /** "Новый кадр →". */
  showLatest(): void {
    if (this.over || this.last === null) return;
    this.selected = this.last;
    this.hasNew = false;
    this.changed();
  }

  /** The show ended: the ribbon is cleared. */
  end(): void {
    if (this.status === 'ended' || this.status === 'not_found') return;
    this.frames = [];
    this.selected = null;
    this.hasNew = false;
    this.status = 'ended';
    this.changed();
  }

  /** The link leads nowhere. */
  notFound(): void {
    if (this.status === 'ended' || this.status === 'not_found') return;
    this.frames = [];
    this.selected = null;
    this.hasNew = false;
    this.status = 'not_found';
    this.changed();
  }
}

/** Text for the status strip and the message of the page (null: nothing to say). */
export function statusMessage(s: ViewerStatus): string | null {
  switch (s) {
    case 'connecting':
      return 'Подключение…';
    case 'offline':
      return 'Нет связи — переподключаюсь…';
    case 'ended':
      return 'Показ завершён. Кадры удалены.';
    case 'not_found':
      return 'Показ не найден: ссылка неверна или показ уже завершён.';
    case 'error':
      return 'Страница не может подключиться: адрес реле не задан.';
    default:
      return null;
  }
}
