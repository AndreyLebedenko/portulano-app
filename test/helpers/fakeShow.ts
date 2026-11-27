// Fakes for the tests of the push presentation (step 9.3): timers and the "online" event that are moved by hand,
// a store of the device in memory, a relay client that answers from a script, a screen that records what it was told.

import { vi } from 'vitest';
import type { QueueEnv } from '../../src/app/frameQueue';
import { RelayError, type RelayClient } from '../../src/app/relayClient';
import { ShowControl, type MenuModel, type ShowPlatform, type ShowUi, type ShowView } from '../../src/app/showControl';
import { ShowStore, type MetaLike } from '../../src/app/showStore';

/** Timers and "online" of the queue, moved by hand. */
export class FakeEnv implements QueueEnv {
  now = 0;
  private timers: { id: number; at: number; fn: () => void }[] = [];
  private nextId = 1;
  private online = new Set<() => void>();
  /** Delays of every timer set, in order. */
  delays: number[] = [];

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.delays.push(ms);
    this.timers.push({ id, at: this.now + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== h);
  }
  onOnline(fn: () => void): () => void {
    this.online.add(fn);
    return () => this.online.delete(fn);
  }
  /** Moves the clock and runs the timers that came due (in time order). */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.now = Math.max(this.now, due.at);
      due.fn();
      await settle();
    }
    this.now = end;
  }
  async goOnline(): Promise<void> {
    for (const fn of [...this.online]) fn();
    await settle();
  }
  get pendingTimers(): number {
    return this.timers.length;
  }
}

/** Lets the promises that are ready run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

export function memoryMeta(kv = new Map<string, unknown>()): MetaLike & { kv: Map<string, unknown> } {
  return {
    kv,
    getMeta: async (k) => kv.get(k),
    putMeta: async (e) => {
      for (const [k, v] of Object.entries(e)) kv.set(k, v);
    },
  };
}

export const OWNER_KEY = 'OWNER-KEY-VALUE-123';
export const SHOW_SECRET = 'SHOW-SECRET-VALUE-456';
export const SHOW_ID = 'SHOW-ID-AAAAAAAAAAAAA';

export function png(tag: number): Blob {
  return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, tag])], { type: 'image/png' });
}

export async function tagOf(b: Blob): Promise<number> {
  return new Uint8Array(await b.arrayBuffer())[4]!;
}

export interface Harness {
  control: ShowControl;
  env: FakeEnv;
  kv: Map<string, unknown>;
  toasts: string[];
  views: ShowView[];
  menus: MenuModel[];
  qr: string[];
  keyPrompts: { retry: boolean }[];
  /** Answers of askKey, taken in order (null: cancelled). */
  keyAnswers: (string | null)[];
  confirmAnswer: { value: boolean; asked: number[] };
  client: { createShow: ReturnType<typeof vi.fn>; sendFrame: ReturnType<typeof vi.fn>; listFrames: ReturnType<typeof vi.fn>; endShow: ReturnType<typeof vi.fn> };
  /** Frames the fake relay accepted, by the number of the PNG tag. */
  accepted: number[];
  captured: Blob[];
  clock: { wall: number; tick: number };
  platform: ShowPlatform & { copied: string[]; copyFails: boolean };
  sharedFrames: number;
  restart(): ShowControl;
}

interface Options {
  kv?: Map<string, unknown>;
  shareLink?: boolean;
}

/** A control wired to fakes. The relay accepts frames and numbers them, unless the test says otherwise. */
export function harness(options: Options = {}): Harness {
  const env = new FakeEnv();
  const meta = memoryMeta(options.kv);
  const toasts: string[] = [];
  const views: ShowView[] = [];
  const menus: MenuModel[] = [];
  const qr: string[] = [];
  const keyPrompts: { retry: boolean }[] = [];
  const keyAnswers: (string | null)[] = [OWNER_KEY];
  const confirmAnswer = { value: true, asked: [] as number[] };
  const accepted: number[] = [];
  const clock = { wall: 1_000_000, tick: 0 };
  const captured: Blob[] = [];
  let nextTag = 1;
  let n = 0;

  const client = {
    createShow: vi.fn(async (key: string) => {
      if (key !== OWNER_KEY) throw new RelayError('unauthorized', 401);
      return { id: SHOW_ID, secret: SHOW_SECRET, expiresAt: clock.wall + 24 * 3600_000 };
    }),
    sendFrame: vi.fn(async (_id: string, _secret: string, blob: Blob) => {
      accepted.push(await tagOf(blob));
      n++;
      return { n, t: clock.wall };
    }),
    listFrames: vi.fn(async () => ({ frames: Array.from({ length: n }, (_, i) => ({ n: i + 1, t: 1, size: 1 })), ended: false })),
    endShow: vi.fn(async () => undefined),
  };

  const platform = {
    href: () => 'https://author.example/portulano-site/index.html',
    copied: [] as string[],
    copyFails: false,
    async copy(text: string) {
      if (platform.copyFails) throw new Error('denied');
      platform.copied.push(text);
    },
    shareLink: options.shareLink ? vi.fn(async () => undefined) : undefined,
  };

  let control!: ShowControl;
  const h = {} as Harness;
  const ui: ShowUi = {
    askKey: async (retry) => {
      keyPrompts.push({ retry });
      return keyAnswers.length > 0 ? keyAnswers.shift()! : null;
    },
    confirmEnd: (queued) => {
      confirmAnswer.asked.push(queued);
      return confirmAnswer.value;
    },
    toast: (m) => void toasts.push(m),
    openMenu: () => void menus.push(control.menu()),
    showQr: (link) => void qr.push(link),
    render: (v) => void views.push(v),
  };

  const make = () =>
    new ShowControl({
      client: client as unknown as RelayClient,
      store: new ShowStore(async () => meta),
      ui,
      platform,
      capture: async () => {
        const b = png(nextTag++);
        captured.push(b);
        return b;
      },
      shareFrame: async () => void h.sharedFrames++,
      queueEnv: env,
      wall: () => clock.wall,
      tick: () => clock.tick,
    });
  control = make();
  Object.assign(h, {
    control,
    env,
    kv: meta.kv,
    toasts,
    views,
    menus,
    qr,
    keyPrompts,
    keyAnswers,
    confirmAnswer,
    client,
    accepted,
    captured,
    clock,
    platform,
    sharedFrames: 0,
    restart: () => (h.control = control = make()),
  });
  return h;
}
