// The push presentation in the app (step 9.3, Р-9.1, М-30, К-19): start and end of a show, the owner key,
// the link for viewers, a held button of the pult → a frame to the relay (through the queue of frameQueue.ts),
// the state shown on the pult and in the diagnostics. Logic only: the pult is showPult.ts, the window of the
// show, the key dialog and the QR screen are in showUi.ts, the frame itself comes from snapshot.ts, the talk
// to the relay is relayClient.ts.
//
// Rules this module keeps:
//  - the owner key is pasted once; the relay checks it at once by creating the show with it; a good key is
//    saved on the device, an answer 401 (the key was changed) asks for it again;
//  - the show (id, secret, expiry, frames sent) is kept on the device, so it survives a restart of the PWA;
//    an expired show, or one the relay says is over, is dropped with a toast;
//  - the key and the secret of the show never get to a toast or the diagnostics (only "key is set");
//  - a frame that the relay refuses for good is not lost silently: a toast says which and why, and the
//    frames behind it go on (what happens to each refusal is in `dropped`).

import { t } from '../i18n';
import { FrameQueue, QUEUE_MAX, type QueueEnv, type QueuedFrame } from './frameQueue';
import { RelayError, SHOW_TTL_MS, type RelayClient } from './relayClient';
import type { ShowStore, StoredShow } from './showStore';

/** What the pult and the window of the show need to know. */
export interface ShowView {
  live: boolean;
  /** Frames the relay accepted. */
  sent: number;
  /** Frames not delivered yet (the one in flight and the waiting ones). */
  queued: number;
  /** The frame at the head cannot get through now: no connection to the relay. */
  waiting: boolean;
  /** The address viewers open; null without a show. */
  link: string | null;
  /** The screen is being turned into a frame right now. */
  capturing: boolean;
  /** The picture of the last frame the relay took; null without a show, before the first one and after a restart (the app keeps no pictures). */
  frame: Blob | null;
}

export type MenuAction = 'start' | 'shareFrame' | 'copyLink' | 'shareLink' | 'qr' | 'end';

export interface MenuItem {
  action: MenuAction;
  label: string;
}

export interface MenuModel {
  /** Lines above the items: the state of the show and the link. */
  info: string[];
  items: MenuItem[];
}

/** The screen of the app the controller works through (showUi.ts in the browser, a fake in tests). */
export interface ShowUi {
  /** Asks for the owner key; `retry`: the relay did not accept the previous one. null: cancelled. */
  askKey(retry: boolean): Promise<string | null>;
  /** The question before "Завершить показ" (the viewers lose the ribbon); `queued` frames have not got through. */
  confirmEnd(queued: number): boolean | Promise<boolean>;
  toast(message: string): void;
  /** Opens the window of the show, or without a show the menu to start one (`menu()` has its content). */
  openMenu(): void;
  showQr(link: string): void;
  render(view: ShowView): void;
}

export interface ShowPlatform {
  /** Address of the page the app runs on (the viewer link is built from it). */
  href(): string;
  copy(text: string): Promise<void>;
  /** The system "Поделиться" with a link; absent where the browser has none. */
  shareLink?(url: string): Promise<void>;
}

export interface ShowDeps {
  client: Pick<RelayClient, 'createShow' | 'sendFrame' | 'listFrames' | 'endShow'>;
  store: ShowStore;
  ui: ShowUi;
  platform: ShowPlatform;
  /** The frame of the screen as a PNG; null when there is nothing to show (the reason is reported already). */
  capture(): Promise<Blob | null>;
  /** The step 9.1 delivery: the frame goes to the system "Поделиться" or is downloaded. */
  shareFrame(): Promise<void>;
  queueEnv: QueueEnv;
  /** Wall clock, ms since epoch (expiry of the show). */
  wall(): number;
  /** Monotonic clock, ms (time from the end of the hold to the answer of the relay). */
  tick(): number;
}

/** `https://host/path/view.html#<id>`: the page of viewers lies next to the app. */
export function viewerUrl(pageHref: string, showId: string): string {
  const u = new URL('view.html', pageHref);
  u.search = '';
  u.hash = showId;
  return u.href;
}

/** "3 отправлено" / "3 отправлено, 1 в очереди" / "нет связи, 3 отправлено, 2 в очереди". */
export function statusText(v: Pick<ShowView, 'sent' | 'queued' | 'waiting'>): string {
  const parts: string[] = [];
  if (v.waiting) parts.push(t.show.offline);
  parts.push(t.show.sent(v.sent));
  if (v.queued > 0) parts.push(t.show.queued(v.queued));
  return parts.join(', ');
}

/** Wording of a failure for a toast. Only the kind and the status are used: never what was sent. */
export function relayErrorText(e: unknown): string {
  if (!(e instanceof RelayError)) return t.show.unknownError;
  switch (e.kind) {
    case 'offline':
      return t.show.relayOffline;
    case 'unauthorized':
      return t.show.relayUnauthorized;
    case 'forbidden':
      return t.show.relayForbidden;
    case 'ended':
      return t.show.relayEnded;
    case 'too_large':
      return t.show.relayTooLarge;
    case 'too_many_frames':
      return t.show.relayTooMany;
    case 'not_configured':
      return t.show.relayNotConfigured;
    default:
      return t.show.relayStatus(e.status);
  }
}

interface LastRelay {
  n: number;
  /** From the end of the hold of the button to the answer of the relay, ms. */
  ms: number;
  attempts: number;
}

export class ShowControl {
  private show: StoredShow | null = null;
  private ownerKey: string | null = null;
  private starting = false;
  private ending = false;
  private last: LastRelay | null = null;
  private droppedCount = 0;
  private capturing = false;
  /** The last delivered frame of this run of the app (the thumbnail of the pult). */
  private frame: Blob | null = null;
  private persistWarned = false;
  private readonly queue: FrameQueue;

  constructor(private readonly d: ShowDeps) {
    this.queue = new FrameQueue(
      {
        send: (f) => this.sendOne(f),
        sent: (f, answer, attempts) => this.onSent(f, answer, attempts),
        dropped: (f, e) => this.onDropped(f, e),
        changed: () => this.render(),
      },
      d.queueEnv,
    );
  }

  // ---------- state ----------

  view(): ShowView {
    const s = this.show;
    return {
      live: s !== null,
      sent: s?.sent ?? 0,
      queued: this.queue.length,
      waiting: this.queue.state === 'waiting',
      link: s ? viewerUrl(this.d.platform.href(), s.id) : null,
      capturing: this.capturing,
      frame: s ? this.frame : null,
    };
  }

  private render(): void {
    this.d.ui.render(this.view());
  }

  /** Lines for the diagnostics panel: the state of the show, "key is set", the last answer of the relay. Never the key or the secret. */
  diagLines(): string[] {
    const v = this.view();
    const lines = [
      v.live ? t.show.diagLive(statusText(v), this.droppedCount) : t.show.diagNone,
      t.show.diagKey(!!this.ownerKey),
    ];
    if (this.last) {
      lines.push(t.show.diagLast(this.last.n, Math.round(this.last.ms), this.last.attempts));
    }
    return lines;
  }

  private async saveShow(): Promise<void> {
    try {
      await this.d.store.saveShow(this.show);
    } catch {
      if (!this.persistWarned) {
        this.persistWarned = true;
        this.d.ui.toast(t.show.notPersisted);
      }
    }
  }

  /** Back to "no show": the queue is dropped, the stored show is removed. */
  private async reset(): Promise<void> {
    this.show = null;
    this.frame = null;
    this.queue.clear();
    this.last = null;
    this.droppedCount = 0;
    this.render();
    await this.saveShow();
  }

  // ---------- before the app restarts itself ----------

  /**
   * For a restart the app asks for itself (switching the language): 'busy' while something of the show lives in
   * memory only (a frame on its way or being made, the show being started or ended); otherwise the show is written
   * to the device and the answer says whether it is there ('saved' without a show too: nothing to lose).
   */
  async settle(): Promise<'saved' | 'busy' | 'unsaved'> {
    if (this.starting || this.ending || this.capturing || this.queue.length > 0) return 'busy';
    // Without a show nothing is written: the one on the device may not have been read yet (`restore`).
    if (!this.show) return 'saved';
    try {
      await this.d.store.saveShow(this.show);
      return 'saved';
    } catch {
      return 'unsaved';
    }
  }

  // ---------- start of the app ----------

  /** After a restart: the key and the show come back from the device; a show that is over is dropped. */
  async restore(): Promise<void> {
    try {
      this.ownerKey = await this.d.store.loadKey();
      this.show = await this.d.store.loadShow();
    } catch {
      this.d.ui.toast(t.show.unreadable);
      return;
    }
    const s = this.show;
    if (!s) return;
    if (s.expiresAt <= this.d.wall()) {
      await this.reset();
      this.d.ui.toast(t.show.expired);
      return;
    }
    this.render();
    // Is it still there? The relay is the judge (the author may have ended it on another device, or it was cleaned up).
    try {
      const list = await this.d.client.listFrames(s.id);
      if (this.show !== s) return;
      if (list.ended) {
        await this.reset();
        this.d.ui.toast(t.show.alreadyEnded);
        return;
      }
      const top = list.frames.reduce((m, f) => Math.max(m, f.n), 0);
      if (top !== s.sent) {
        s.sent = top;
        this.render();
        await this.saveShow();
      }
    } catch (e) {
      if (this.show !== s) return;
      if (e instanceof RelayError && e.kind === 'ended') {
        await this.reset();
        this.d.ui.toast(t.show.alreadyEnded);
      }
      // No network: the show stays; the first frame says more.
    }
  }

  // ---------- the buttons ----------

  /** "Показать" of "Меню" and the thumbnail of the pult: the window of the show (without a show, the menu to start one). Never sends. */
  open(): void {
    this.d.ui.openMenu();
  }

  /** The button of the pult was held: the screen as it is now goes to the relay. Nothing without a show. */
  async sendFrame(): Promise<void> {
    const show = this.show;
    if (!show || this.capturing) return;
    const pressedAt = this.d.tick();
    this.capturing = true;
    this.render();
    let blob: Blob | null;
    try {
      blob = await this.d.capture();
    } finally {
      this.capturing = false;
      this.render();
    }
    if (!blob) return;
    if (this.show !== show) {
      this.d.ui.toast(t.show.endedWhileCapturing);
      return;
    }
    if (!this.queue.enqueue({ blob, pressedAt })) {
      this.d.ui.toast(t.show.queueFull(QUEUE_MAX));
    }
  }

  menu(): MenuModel {
    const v = this.view();
    if (!v.live) {
      return {
        info: [],
        items: [
          { action: 'start', label: t.show.start },
          { action: 'shareFrame', label: t.show.shareFrame },
        ],
      };
    }
    const items: MenuItem[] = [{ action: 'copyLink', label: t.show.copyLink }];
    if (this.d.platform.shareLink) items.push({ action: 'shareLink', label: t.show.shareLink });
    items.push({ action: 'qr', label: t.show.qr }, { action: 'end', label: t.show.end });
    return { info: [t.show.running(statusText(v)), v.link!], items };
  }

  async act(action: MenuAction): Promise<void> {
    switch (action) {
      case 'start':
        return this.start();
      case 'shareFrame':
        return this.d.shareFrame();
      case 'copyLink':
        return this.copyLink();
      case 'shareLink':
        return this.shareLink();
      case 'qr': {
        const link = this.view().link;
        if (link) this.d.ui.showQr(link);
        return;
      }
      case 'end':
        return this.end();
    }
  }

  private async copyLink(): Promise<void> {
    const link = this.view().link;
    if (!link) return;
    try {
      await this.d.platform.copy(link);
      this.d.ui.toast(t.show.linkCopied);
    } catch {
      this.d.ui.toast(t.show.copyFailed);
    }
  }

  private async shareLink(): Promise<void> {
    const link = this.view().link;
    if (!link || !this.d.platform.shareLink) return;
    try {
      await this.d.platform.shareLink(link);
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') return; // the author closed the system window
      this.d.ui.toast(t.show.shareLinkFailed);
    }
  }

  // ---------- start and end ----------

  /** "Начать показ": the owner key (asked for the first time, or when the relay refused the saved one) and a new show. */
  async start(): Promise<void> {
    if (this.show || this.starting) return;
    this.starting = true;
    try {
      let key = this.ownerKey;
      let pasted = false;
      let retry = false;
      for (;;) {
        if (!key) {
          key = (await this.d.ui.askKey(retry))?.trim() || null;
          if (!key) return; // cancelled
          pasted = true;
        }
        try {
          const info = await this.d.client.createShow(key);
          if (pasted) await this.rememberKey(key);
          this.show = { id: info.id, secret: info.secret, expiresAt: info.expiresAt, sent: 0 };
          this.last = null;
          this.droppedCount = 0;
          this.render();
          await this.saveShow();
          this.d.ui.toast(t.show.started);
          this.d.ui.openMenu();
          return;
        } catch (e) {
          if (e instanceof RelayError && e.kind === 'unauthorized') {
            // The key was wrong (or changed since it was saved): forget it and ask again.
            await this.forgetKey(false);
            key = null;
            pasted = false;
            retry = true;
            continue;
          }
          this.d.ui.toast(t.show.notStarted(relayErrorText(e)));
          return;
        }
      }
    } finally {
      this.starting = false;
    }
  }

  private async rememberKey(key: string): Promise<void> {
    this.ownerKey = key;
    try {
      await this.d.store.saveKey(key);
    } catch {
      this.d.ui.toast(t.show.keyNotSaved);
    }
  }

  /** "Забыть ключ" (diagnostics, and after a refusal of the relay): the next "Начать показ" asks for it. A show in progress goes on. */
  async forgetKey(announce = true): Promise<void> {
    this.ownerKey = null;
    try {
      await this.d.store.saveKey(null);
    } catch {
      /* nothing was stored we could remove */
    }
    if (announce) this.d.ui.toast(t.show.keyRemoved);
  }

  /** "Завершить показ": after a confirmation the relay deletes the frames and the viewers see the end. */
  async end(): Promise<void> {
    const show = this.show;
    if (!show || this.ending) return;
    this.ending = true;
    try {
      if (!(await this.d.ui.confirmEnd(this.queue.length))) return;
      try {
        await this.d.client.endShow(show.id, show.secret);
      } catch (e) {
        if (!(e instanceof RelayError && e.kind === 'forbidden')) {
          this.d.ui.toast(t.show.notEnded(relayErrorText(e)));
          return;
        }
        // The secret is refused: this is not our show any more. It cannot be ended from here; drop it.
      }
      if (this.show !== show) return;
      await this.reset();
      this.d.ui.toast(t.show.ended);
    } finally {
      this.ending = false;
    }
  }

  // ---------- frames ----------

  private sendOne(f: QueuedFrame): Promise<{ n: number; t: number }> {
    const s = this.show;
    if (!s) return Promise.reject(new RelayError('ended'));
    return this.d.client.sendFrame(s.id, s.secret, f.blob);
  }

  private onSent(f: QueuedFrame, answer: { n: number; t: number }, attempts: number): void {
    const s = this.show;
    if (!s) return;
    s.sent = Math.max(s.sent, answer.n);
    s.expiresAt = answer.t + SHOW_TTL_MS;
    this.last = { n: answer.n, ms: this.d.tick() - f.pressedAt, attempts };
    this.frame = f.blob;
    this.render();
    void this.saveShow();
  }

  /** The relay refused a frame for good. What happens to it: it is dropped (not sent), a toast says why; the frames behind it go on. */
  private onDropped(_f: QueuedFrame, e: unknown): void {
    this.droppedCount++;
    const kind = e instanceof RelayError ? e.kind : null;
    if (kind === 'ended' || kind === 'forbidden') {
      // The show is over for good (ended elsewhere, expired, or the secret is not ours): the rest of the queue is pointless.
      const lost = this.queue.length;
      void this.reset();
      this.d.ui.toast(t.show.reset(relayErrorText(e), lost));
      return;
    }
    this.d.ui.toast(t.show.frameDropped(relayErrorText(e), kind === 'too_large'));
    this.render();
  }
}
