// The pult of a show (Р-9.1): at the top left while a show is going on. A round button that sends the frame
// when it is held (holdGesture.ts), and next to it the last frame the relay took, with the number of frames
// sent and the state of the link; a tap there opens the window of the show (showUi.ts). It only draws the
// view of showControl.ts and passes the author's wishes on.

import { HOLD_MS, HoldGesture, type HoldSource, type HoldTimers } from './holdGesture';
import { icon } from './icons';
import { statusText, type ShowView } from './showControl';

export const HOLD_HINT = 'Удерживайте, чтобы отправить кадр';
/** How long the button shows that a frame was delivered, ms. */
export const DONE_MS = 1500;
/** A pointer that strays this far outside the button has left it, px. */
export const LEAVE_SLOP_PX = 12;

const RING = '<svg class="pult-ring" viewBox="0 0 56 56" aria-hidden="true" focusable="false"><circle cx="28" cy="28" r="25"/></svg>';
/** Keys that hold the button, by the id their press goes under. */
const KEYS: Readonly<Record<string, number>> = { Enter: 1, ' ': 2 };

export interface ShowPultParts {
  /** `#show-pult`, hidden without a show. */
  root: HTMLElement;
  /** Palm rejection of the work area: may a finger act at `t`. */
  touchAllowed(t: number): boolean;
  /** The button was held: take the frame of the screen and send it. */
  send(): void;
  /** The thumbnail was tapped: the window of the show. */
  open(): void;
  toast(message: string): void;
  timers?: HoldTimers;
  urls?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
}

export class ShowPult {
  private readonly sendButton: HTMLButtonElement;
  private readonly last: HTMLButtonElement;
  private readonly thumb: HTMLImageElement;
  /** Stands for the picture when there is none (after a restart, before the first frame): the number of frames. */
  private readonly blank: HTMLElement;
  private readonly count: HTMLElement;
  private readonly queue: HTMLElement;
  private readonly offline: HTMLElement;
  private readonly hold: HoldGesture;
  private readonly timers: HoldTimers;
  private readonly urls: NonNullable<ShowPultParts['urls']>;
  private frame: Blob | null = null;
  private url: string | null = null;
  private capturing = false;
  private doneTimer: unknown = null;

  constructor(private readonly p: ShowPultParts) {
    this.timers = p.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
    this.urls = p.urls ?? URL;
    this.hold = new HoldGesture(
      {
        touchAllowed: (t) => p.touchAllowed(t),
        ready: () => !this.capturing,
        filling: (on) => void p.root.classList.toggle('holding', on),
        fire: () => p.send(),
        hint: () => p.toast(HOLD_HINT),
      },
      this.timers,
    );

    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string) => {
      const e = document.createElement(tag);
      e.className = className;
      return e;
    };
    this.sendButton = el('button', 'pult-send');
    this.sendButton.type = 'button';
    this.sendButton.innerHTML = `${RING}<span class="pult-go">${icon('show')}</span><span class="pult-ok">${icon('check')}</span>`;
    this.sendButton.title = HOLD_HINT;
    this.sendButton.setAttribute('aria-label', 'Отправить кадр (удерживать)');
    this.sendButton.setAttribute('style', `--hold: ${HOLD_MS}ms`);
    this.bindSend(this.sendButton);

    this.last = el('button', 'pult-last');
    this.last.type = 'button';
    this.thumb = el('img', 'pult-thumb hidden');
    this.thumb.alt = '';
    this.thumb.draggable = false;
    this.blank = el('span', 'pult-blank');
    this.count = el('span', 'pult-count');
    this.queue = el('span', 'pult-queue hidden');
    this.offline = el('span', 'pult-offline hidden');
    this.offline.textContent = 'нет связи';
    this.last.append(this.thumb, this.blank, this.count, this.queue, this.offline);
    this.last.addEventListener('click', () => p.open());
    this.last.addEventListener('contextmenu', (e) => e.preventDefault());

    p.root.append(this.sendButton, this.last);
  }

  /** No "click" listener: only a full hold sends (a short tap, or the click a browser makes of it, does not). */
  private bindSend(b: HTMLButtonElement): void {
    const source = (e: PointerEvent): HoldSource => (e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse');
    const inside = (e: PointerEvent) => {
      const r = b.getBoundingClientRect();
      return (
        e.clientX >= r.left - LEAVE_SLOP_PX &&
        e.clientX <= r.left + r.width + LEAVE_SLOP_PX &&
        e.clientY >= r.top - LEAVE_SLOP_PX &&
        e.clientY <= r.top + r.height + LEAVE_SLOP_PX
      );
    };
    b.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return; // the right button of a mouse, the barrel button of a pen
      try {
        b.setPointerCapture(e.pointerId); // a mouse that strays is still followed
      } catch {
        /* no active pointer */
      }
      this.hold.start(source(e), e.pointerId, e.timeStamp);
    });
    b.addEventListener('pointermove', (e) => {
      if (!inside(e)) this.hold.cancel(source(e), e.pointerId);
    });
    b.addEventListener('pointerup', (e) => {
      if (inside(e)) this.hold.release(source(e), e.pointerId);
      else this.hold.cancel(source(e), e.pointerId);
    });
    for (const type of ['pointercancel', 'lostpointercapture'] as const) b.addEventListener(type, (e) => this.hold.cancel(source(e), e.pointerId));
    b.addEventListener('keydown', (e) => {
      const id = KEYS[e.key];
      if (id === undefined) return;
      e.preventDefault(); // no click of the button, no scrolling
      if (!e.repeat) this.hold.start('key', id, e.timeStamp);
    });
    b.addEventListener('keyup', (e) => {
      const id = KEYS[e.key];
      if (id === undefined) return;
      e.preventDefault();
      this.hold.release('key', id);
    });
    b.addEventListener('blur', () => this.hold.abort());
    // iPadOS: a long press must not bring up the callout, the selection or the magnifier.
    for (const type of ['touchstart', 'contextmenu', 'selectstart'] as const) b.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }

  /** The pen touched the sheet. */
  penDown(): void {
    this.hold.penDown();
  }

  /** The app went to the background: a press does not carry over. */
  abort(): void {
    this.hold.abort();
  }

  render(view: ShowView): void {
    const root = this.p.root.classList;
    root.toggle('hidden', !view.live);
    this.capturing = view.capturing;
    if (!view.live) {
      this.hold.abort();
      this.endDone();
    }
    root.toggle('warn', view.waiting);
    root.toggle('busy', view.capturing || (view.queued > 0 && !view.waiting));
    this.showFrame(view.frame);

    this.blank.textContent = String(view.sent);
    this.count.textContent = `отправлено: ${view.sent}`;
    // One frame on its way is the normal case; more than one, or no link, is a queue the author should see.
    const backlog = view.waiting || view.queued > 1;
    const sending = !backlog && (view.capturing || view.queued > 0);
    this.queue.textContent = backlog ? `в очереди: ${view.queued}` : sending ? 'отправка…' : '';
    this.queue.classList.toggle('hidden', !backlog && !sending);
    this.queue.classList.toggle('alert', backlog);
    this.offline.classList.toggle('hidden', !view.waiting);
    this.last.setAttribute('aria-label', `Окно показа: ${statusText(view)}`);
  }

  /** The picture of the last delivered frame; a new one is also the sign that it arrived. */
  private showFrame(frame: Blob | null): void {
    if (frame === this.frame) return;
    this.frame = frame;
    const old = this.url;
    this.url = frame ? this.urls.createObjectURL(frame) : null;
    if (this.url) this.thumb.src = this.url;
    else this.thumb.removeAttribute('src');
    if (old) this.urls.revokeObjectURL(old);
    this.thumb.classList.toggle('hidden', !frame);
    this.blank.classList.toggle('hidden', !!frame);
    if (!frame) return;
    this.endDone();
    this.p.root.classList.add('done');
    this.doneTimer = this.timers.setTimeout(() => this.endDone(), DONE_MS);
  }

  private endDone(): void {
    if (this.doneTimer !== null) this.timers.clearTimeout(this.doneTimer);
    this.doneTimer = null;
    this.p.root.classList.remove('done');
  }
}
