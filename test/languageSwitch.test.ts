// Picking the other language in "Меню" (Р-4.6, app/languageSwitch.ts): the real App on a fake screen, with its
// pages in a fake database and a fake relay. The app may restart only when nothing is lost by it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { LanguageSwitch, type SwitchHost } from '../src/app/languageSwitch';
import { ShowStore } from '../src/app/showStore';
import { HOLD_MS } from '../src/app/holdGesture';
import { MetaKey, PageStore, SaveScheduler } from '../src/app/storage';
import { LANG_KEY, setLanguage } from '../src/i18n';
import { defaultPage } from '../src/model/migrate';
import type { StoredPage } from '../src/model/page';
import type { TextObject } from '../src/model/textObject';
import { by, fakeNode, type FakeNode } from './helpers/fakePanels';
import { SHOW_ID, SHOW_SECRET, png } from './helpers/fakeShow';

const relay = vi.hoisted(() => ({ sendFrame: vi.fn(), listFrames: vi.fn(), createShow: vi.fn(), endShow: vi.fn() }));
vi.mock('../src/app/relayClient', async (original) => ({ ...(await original<object>()), createRelayClient: () => relay }));
vi.mock('../src/app/pageView', async (original) => ({
  ...(await original<object>()),
  renderPage: () => ({ focusStrokes: 0, annotationStrokes: 0, vectorDrawn: new Set() }),
}));

const ctx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? (s: string) => ({ width: s.length * 16 }) : () => {}), set: () => true });

let nodes: Record<string, FakeNode>;
/** What happened, in order: 'saved', 'language en', 'reload'. */
let log: string[];
let saved: StoredPage[];
let meta: Map<string, unknown>;
let savePage: (page: StoredPage) => Promise<void>;

function node(): FakeNode {
  return Object.assign(fakeNode(), { getContext: () => ctx, toBlob: (done: (b: Blob) => void) => done(png(1)), blur: () => {} });
}

beforeEach(() => {
  vi.useFakeTimers();
  setLanguage('ru');
  nodes = {};
  log = [];
  saved = [];
  const page = defaultPage({ pageId: 'page-1', projectId: 'proj', title: 'Моя страница', newId: () => 'canvas-1', now: 1 });
  meta = new Map<string, unknown>([
    [MetaKey.deviceId, 'device'],
    [MetaKey.projectId, 'proj'],
    [MetaKey.userPageId, 'page-1'],
  ]);
  savePage = async (p) => {
    saved.push(p);
    log.push('saved');
  };
  const store = {
    getMeta: async (k: string) => meta.get(k),
    putMeta: async (entries: Record<string, unknown>) => void Object.entries(entries).forEach(([k, v]) => meta.set(k, v)),
    loadPage: async () => page,
    savePage: (p: StoredPage) => savePage(p),
  };
  vi.spyOn(PageStore, 'open').mockResolvedValue(store as unknown as PageStore);
  vi.stubGlobal('document', {
    getElementById: (id: string) => (nodes[id] ??= node()),
    createElement: node,
    body: node(),
    documentElement: { style: { setProperty: () => {} } },
    querySelector: () => null,
    addEventListener: () => {},
  });
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 820, devicePixelRatio: 1, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('location', { href: 'https://author.example/index.html', reload: () => log.push('reload') });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: (k: string, v: string) => log.push(`${k === LANG_KEY ? 'language' : k} ${v}`) });
  relay.sendFrame.mockReset().mockImplementation(async () => ({ n: 1, t: Date.now() }));
  relay.listFrames.mockReset().mockResolvedValue({ frames: [], ended: false });
  relay.createShow.mockReset().mockResolvedValue({ id: SHOW_ID, secret: SHOW_SECRET, expiresAt: Date.now() + 3600_000 });
});

afterEach(() => {
  setLanguage('ru');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function start() {
  nodes['toast'] = node();
  const pult = (nodes['show-pult'] = node());
  const app = new App();
  await run(10);
  const get = <T>(name: string) => Reflect.get(app, name) as T;
  const call = (name: string, ...args: unknown[]) => (Reflect.get(app, name) as (...a: unknown[]) => void).apply(app, args);
  const pick = async () => {
    by(nodes['menu']!, 'English').click();
    await run(10);
  };
  /** A text block, empty, in focus. */
  const textFocus = () => {
    const page = get<{ page: { addText(at: { x: number; y: number }): TextObject } }>('session').page;
    const block = page.addText({ x: 100, y: 600 });
    call('enterFocus', block, 0);
    return block;
  };
  const toast = () => nodes['toast']!.textContent;
  return { app, get, call, pick, textFocus, toast, pult };
}

const lastFlow = (block: TextObject) => new TextDecoder().decode(saved.at(-1)!.inks.get(`${block.id}.flow`)!);
const switched = ['language en', 'reload'];

describe('picking the other language', () => {
  it('stores the choice and restarts the app', async () => {
    const r = await start();
    await r.pick();
    expect(log).toEqual(switched);
  });

  it('the word being typed becomes content and is on the device before the restart', async () => {
    const r = await start();
    const block = r.textFocus();
    r.get<{ type(raw: string): void }>('text').type('hello');
    expect(block.items).toEqual([]); // a draft, not content yet
    await r.pick();
    expect(log).toEqual(['saved', ...switched]);
    expect(lastFlow(block)).toContain('hello');
  });

  it('an edit that waits for its delayed save is written first', async () => {
    const r = await start();
    const block = r.textFocus();
    r.get<{ type(raw: string): void }>('text').type('one ');
    expect(saved).toEqual([]); // the save is still waiting
    await r.pick();
    expect(log).toEqual(['saved', ...switched]);
    expect(lastFlow(block)).toContain('one');
  });

  it('waits for a write that is already on its way', async () => {
    const r = await start();
    r.textFocus();
    let finish!: () => void;
    savePage = () => new Promise<void>((resolve) => (finish = () => (log.push('saved'), resolve())));
    r.get<{ type(raw: string): void }>('text').type('one ');
    await run(1000); // the delayed save started and does not finish
    by(nodes['menu']!, 'English').click();
    await run(100);
    expect(log).toEqual([]);
    finish();
    await run(10);
    expect(log).toEqual(['saved', ...switched]);
  });

  it('takes no pen while it runs', async () => {
    const r = await start();
    r.textFocus();
    savePage = () => new Promise<void>(() => {});
    r.get<{ type(raw: string): void }>('text').type('one ');
    by(nodes['menu']!, 'English').click();
    await run(10);
    const down = vi.spyOn(r.app as unknown as { penDown(p: unknown): void }, 'penDown');
    r.call('onInput', { type: 'penDown', points: [{ x: 600, y: 600, t: 0, pressure: 0.5, pointerType: 'pen' }] });
    expect(down).not.toHaveBeenCalled();
  });

  it('does not restart when the page cannot be saved: the language stays and the work goes on', async () => {
    const r = await start();
    const block = r.textFocus();
    savePage = async () => {
      throw new Error('quota');
    };
    r.get<{ type(raw: string): void }>('text').type('hello');
    await r.pick();
    expect(log).toEqual([]);
    expect(r.toast()).toBe('Язык не переключён: правки не сохранены на этом устройстве');
    expect(block.items).toHaveLength(1); // the word is there
    expect(r.get<{ active: boolean }>('languageSwitch').active).toBe(false);
    savePage = async (p) => void saved.push(p);
    await r.pick(); // once saving works again, the switch does
    expect(log).toEqual(switched);
    expect(lastFlow(block)).toContain('hello');
  });

  it('does not restart when the page lives in memory only', async () => {
    vi.spyOn(PageStore, 'open').mockRejectedValue(new Error('no database'));
    const r = await start();
    await r.pick();
    expect(log).toEqual([]);
    expect(r.toast()).toBe('Язык не переключён: правки не сохранены на этом устройстве');
  });

  it('does not restart when the choice cannot be kept', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('denied');
      },
    });
    const r = await start();
    await r.pick();
    expect(log).toEqual([]);
    expect(r.toast()).toBe('Язык не переключён: выбор не сохраняется на этом устройстве');
  });

  it('says the page is loading while it is', async () => {
    nodes['toast'] = node();
    new App();
    by(nodes['menu']!, 'English').click(); // before the page is read
    expect(nodes['toast']!.textContent).toBe('Идёт загрузка: переключите язык чуть позже');
    await run(10);
    expect(log).toEqual([]);
  });
});

describe('picking the other language during a show', () => {
  const withShow = async () => {
    meta.set(MetaKey.show, { id: SHOW_ID, secret: SHOW_SECRET, expiresAt: Date.now() + 3600_000, sent: 2 });
    relay.listFrames.mockResolvedValue({ frames: [{ n: 2, t: Date.now() }], ended: false });
    return start();
  };

  it('the show is on the device at the restart, so it comes back', async () => {
    const r = await withShow();
    const write = vi.spyOn(ShowStore.prototype, 'saveShow');
    await r.pick();
    expect(log).toEqual(switched);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ id: SHOW_ID, secret: SHOW_SECRET, sent: 2 }));
    expect(meta.get(MetaKey.show)).toMatchObject({ id: SHOW_ID, sent: 2 });
  });

  it('does not restart while a frame is on its way (the queue lives in memory)', async () => {
    const r = await withShow();
    let deliver!: () => void;
    relay.sendFrame.mockImplementation(() => new Promise((resolve) => (deliver = () => resolve({ n: 3, t: Date.now() }))));
    const [send] = r.pult.children as [FakeNode];
    send.rect = { left: 16, top: 86, width: 56, height: 56 };
    send.fire('pointerdown', { pointerId: 1, pointerType: 'pen', button: 0, timeStamp: 10_000, clientX: 40, clientY: 110 });
    await run(HOLD_MS + 10);
    expect(relay.sendFrame).toHaveBeenCalledTimes(1);
    await r.pick();
    expect(log).toEqual([]);
    expect(r.toast()).toBe('Язык не переключён: кадры показа ещё отправляются');
    deliver();
    await run(10);
    await r.pick();
    expect(log).toEqual(switched);
  });

  it('does not restart when the show cannot be kept on the device', async () => {
    const r = await withShow();
    vi.spyOn(ShowStore.prototype, 'saveShow').mockRejectedValue(new Error('quota'));
    await r.pick();
    expect(log).toEqual([]);
    expect(r.toast()).toBe('Язык не переключён: показ не сохраняется на устройстве');
  });
});

describe('LanguageSwitch', () => {
  function host(over: Partial<SwitchHost> = {}) {
    const calls: string[] = [];
    const h: SwitchHost = {
      ready: () => true,
      settleShow: async () => (calls.push('show'), 'saved'),
      finishWriting: () => (calls.push('finish'), true),
      save: async () => (calls.push('save'), true),
      resume: () => void calls.push('resume'),
      store: (l) => (calls.push(`store ${l}`), true),
      reload: () => void calls.push('reload'),
      toast: (m) => void calls.push(m),
      ...over,
    };
    return { calls, switcher: new LanguageSwitch(h) };
  }

  it('settles the show, ends the writing, saves, stores, restarts — once, however often it is tapped', async () => {
    const r = host();
    await Promise.all([r.switcher.switchTo('en'), r.switcher.switchTo('en')]);
    await r.switcher.switchTo('en');
    expect(r.calls).toEqual(['show', 'finish', 'save', 'store en', 'reload']);
    expect(r.switcher.active).toBe(true);
  });

  it('a word refused while the writing ends keeps its toast on the screen: no restart', async () => {
    const r = host({ finishWriting: () => false });
    await r.switcher.switchTo('en');
    expect(r.calls).toEqual(['show', 'resume']);
    expect(r.switcher.active).toBe(false);
  });
});

describe('SaveScheduler.flush', () => {
  it('waits for the write that is on its way, and a failed one leaves its changes pending', async () => {
    let fail!: (e: Error) => void;
    const errors: unknown[] = [];
    const s = new SaveScheduler(0, () => new Promise<void>((_, reject) => (fail = reject)), (e) => errors.push(e));
    s.mark('a');
    void s.flush();
    expect(s.hasPending).toBe(false);
    let done = false;
    const second = s.flush().then(() => (done = true));
    await run(0);
    expect(done).toBe(false);
    fail(new Error('quota'));
    await second;
    expect([s.hasPending, errors.length]).toEqual([true, 1]);
  });
});
