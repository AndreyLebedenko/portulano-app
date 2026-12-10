// The pult of a show wired into the app (Р-9.1): the real App on a fake screen, with a show kept on the device
// and a fake relay. Which of the author's actions send a frame, the palm rejection of the work area on the send
// button, and a block in focus framed below the pult. The database is absent (the page lives in memory), the
// drawing of the page is not looked at.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { ShowStore } from '../src/app/showStore';
import { HOLD_MS } from '../src/app/holdGesture';
import type { Block, Page } from '../src/model/page';
import { toScreen, type Camera } from '../src/view/camera';
import { TOUCH_AFTER_PEN_MS } from '../src/input/palmRejection';
import { by, fakeNode, shown, titles, type FakeNode } from './helpers/fakePanels';
import { SHOW_ID, SHOW_SECRET, png } from './helpers/fakeShow';

const relay = vi.hoisted(() => ({ sendFrame: vi.fn(), listFrames: vi.fn(), createShow: vi.fn(), endShow: vi.fn() }));
vi.mock('../src/app/relayClient', async (original) => ({ ...(await original<object>()), createRelayClient: () => relay }));
vi.mock('../src/app/pageView', async (original) => ({
  ...(await original<object>()),
  renderPage: () => ({ focusStrokes: 0, annotationStrokes: 0, vectorDrawn: new Set() }),
}));

const ctx = new Proxy({}, { get: () => () => {}, set: () => true });

type Screen = Record<string, FakeNode>;
let nodes: Screen;
let body: FakeNode;
let hidden: () => void;
/** The next frame of the app (requestAnimationFrame). */
let nextFrame: () => void;
let visibility: string;

function node(): FakeNode {
  return Object.assign(fakeNode(), {
    getContext: () => ctx,
    toBlob: (done: (b: Blob) => void) => done(png(1)),
    blur: () => {},
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  nodes = {};
  body = node();
  visibility = 'visible';
  vi.stubGlobal('document', {
    getElementById: (id: string) => (nodes[id] ??= node()),
    createElement: node,
    body,
    documentElement: { style: { setProperty: () => {} } },
    querySelector: () => null,
    addEventListener: (type: string, f: () => void) => void (type === 'visibilitychange' && (hidden = f)),
    get visibilityState() {
      return visibility;
    },
  });
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 820, devicePixelRatio: 1, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => ((nextFrame = f), 0));
  vi.stubGlobal('location', { href: 'https://author.example/index.html' });
  let n = 0;
  relay.sendFrame.mockReset().mockImplementation(async () => ({ n: ++n, t: Date.now() }));
  relay.listFrames.mockReset().mockResolvedValue({ frames: [], ended: false });
  relay.endShow.mockReset().mockResolvedValue(undefined);
  vi.spyOn(ShowStore.prototype, 'saveShow').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** The app after its start: `live` — a show is on the device. */
async function start(live = true) {
  // A show started from the app: the owner key is on the device, so no dialog asks for it.
  vi.spyOn(ShowStore.prototype, 'loadKey').mockResolvedValue('owner-key');
  relay.createShow.mockReset().mockResolvedValue({ id: SHOW_ID, secret: SHOW_SECRET, expiresAt: Date.now() + 3600_000 });
  vi.spyOn(ShowStore.prototype, 'loadShow').mockResolvedValue(live ? { id: SHOW_ID, secret: SHOW_SECRET, expiresAt: Date.now() + 3600_000, sent: 0 } : null);
  const pultRoot = (nodes['show-pult'] = node());
  pultRoot.classList.add('hidden');
  const zero = { left: 0, top: 0, width: 0, height: 0 };
  const placed = { left: 12, top: 68, width: 152, height: 92 };
  pultRoot.getBoundingClientRect = () => (shown(pultRoot) ? placed : zero);
  nodes['toast'] = node();

  const app = new App();
  await run(10);
  const [send, last] = pultRoot.children as [FakeNode, FakeNode];
  send.rect = { left: 16, top: 86, width: 56, height: 56 };
  const get = <T>(name: string) => Reflect.get(app, name) as T;
  const at = { clientX: 40, clientY: 110 };
  let id = 1;
  /** A pointer goes down on the send button (and stays). */
  const press = (pointerType = 'touch', timeStamp = 10_000) =>
    send.fire('pointerdown', { pointerId: ++id, pointerType, button: 0, timeStamp, ...at });
  const lift = (pointerType = 'touch') => send.fire('pointerup', { pointerId: id, pointerType, ...at });
  /** A press held long enough, then lifted. */
  const held = async (pointerType = 'touch', timeStamp = 10_000) => {
    press(pointerType, timeStamp);
    await run(HOLD_MS);
    lift(pointerType);
    await run(10);
  };
  /** The pen (or the mouse) on the sheet. */
  const sheet = (phase: 'pointerdown' | 'pointerup', timeStamp: number) =>
    nodes['work']!.fire(phase, { pointerId: 100, pointerType: 'pen', clientX: 600, clientY: 600, pressure: 0.5, tiltX: 0, tiltY: 0, buttons: 1, timeStamp });
  const windowShown = () => body.children.find((c) => c.id === 'show-menu');
  const menuShow = () => by(nodes['menu']!, 'Показать');
  return { app, get, pultRoot, send, last, press, lift, held, sheet, windowShown, menuShow };
}

const frames = () => relay.sendFrame.mock.calls.length;

describe('the app during a show', () => {
  it('has the pult at the top left and no button of the show in the column', async () => {
    const r = await start();
    expect(shown(r.pultRoot)).toBe(true);
    expect(titles(nodes['column']!)).toEqual(['Меню', 'Выбор', 'Выйти из фокуса', 'Отменить', 'Повторить', 'Вставить']);
  });

  it('"Показать" of the menu, the thumbnail and a click or a short tap on the send button send nothing', async () => {
    const r = await start();
    r.menuShow().click();
    await run(10);
    expect(r.windowShown()!.classList.contains('at-pult')).toBe(true);
    r.last.click();
    r.send.click();
    r.press();
    await run(HOLD_MS - 1);
    r.lift();
    await run(HOLD_MS);
    expect(frames()).toBe(0);
    expect(r.windowShown()).toBeDefined();
    expect(nodes['toast']!.textContent).toBe('Удерживайте, чтобы отправить кадр');
  });

  it('a hold sends one frame of the screen, which becomes the picture of the pult', async () => {
    const r = await start();
    await r.held();
    await run(HOLD_MS * 3);
    expect(relay.sendFrame.mock.calls).toEqual([[SHOW_ID, SHOW_SECRET, expect.any(Blob)]]);
    const [thumb, , count] = r.last.children as [FakeNode & { src?: string }, FakeNode, FakeNode];
    expect([shown(thumb), thumb.src?.startsWith('blob:'), count.textContent]).toEqual([true, true, 'отправлено: 1']);
  });

  it('the pen on the sheet breaks off the hold of a finger, and refuses a finger for 300 ms after it lifts', async () => {
    const r = await start();
    r.press('touch', 1000);
    await run(300);
    r.sheet('pointerdown', 1300);
    await run(HOLD_MS);
    r.lift();
    await run(10);
    expect(frames()).toBe(0);

    await r.held('touch', 2000); // the pen is still down
    expect(frames()).toBe(0);
    r.sheet('pointerup', 3000);
    await r.held('touch', 3000 + TOUCH_AFTER_PEN_MS - 1);
    expect(frames()).toBe(0);
    await r.held('touch', 3000 + TOUCH_AFTER_PEN_MS);
    expect(frames()).toBe(1);
  });

  it('the pen on the button holds it while the sheet had the pen a moment ago', async () => {
    const r = await start();
    r.sheet('pointerdown', 1000);
    r.sheet('pointerup', 1100);
    await r.held('pen', 1150);
    expect(frames()).toBe(1);
  });

  it('the app going to the background breaks off the hold', async () => {
    const r = await start();
    r.press();
    await run(300);
    visibility = 'hidden';
    hidden();
    await run(HOLD_MS);
    expect(frames()).toBe(0);
  });

  it('a mouse press on the pult leaves the focus in the keyboard field of a text block', async () => {
    const r = await start();
    const preventDefault = vi.fn();
    r.pultRoot.fire('mousedown', { preventDefault });
    expect(preventDefault).not.toHaveBeenCalled(); // no text in focus: nothing to keep
    const page = r.get<Page>('page');
    Reflect.get(App.prototype, 'enterFocus').call(r.app, page.addText({ x: 0, y: 0 })!, 0);
    r.pultRoot.fire('mousedown', { preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('after the end of the show the pult is gone and "Показать" offers to start one', async () => {
    vi.stubGlobal('confirm', () => true);
    const r = await start();
    r.menuShow().click();
    by(r.windowShown()!, 'Завершить показ').click();
    await run(10);
    expect([relay.endShow.mock.calls.length, shown(r.pultRoot)]).toEqual([1, false]);
    r.menuShow().click();
    expect(r.windowShown()!.classList.contains('at-pult')).toBe(false);
    expect(by(r.windowShown()!, 'Начать показ')).toBeDefined();
    expect(frames()).toBe(0);
  });
});

describe('a block in focus and the pult', () => {
  const BELOW = 68 + 92; // the bottom of the pult

  async function focused(live: boolean, kind: 'canvas' | 'text') {
    const r = await start(live);
    const page = r.get<Page>('page');
    const block: Block = kind === 'text' ? page.addText({ x: 2000, y: 0 })! : page.addCanvas({ x: 2000, y: 0, w: 640, h: 900 })!;
    Reflect.get(App.prototype, 'enterFocus').call(r.app, block, 0);
    Reflect.get(App.prototype, 'finishAnim').call(r.app);
    const top = () => toScreen(r.get<Camera>('pageCam'), block.bounds).y;
    return { ...r, top };
  }

  it.each(['canvas', 'text'] as const)('%s: starts below the pult during a show, where it was without one', async (kind) => {
    const without = await focused(false, kind);
    expect(without.top()).toBeLessThan(BELOW);
    const during = await focused(true, kind);
    expect(during.top()).toBeGreaterThanOrEqual(BELOW);
  });

  it.each(['canvas', 'text'] as const)('%s: is placed anew when the show ends under it', async (kind) => {
    vi.stubGlobal('confirm', () => true);
    const r = await focused(true, kind);
    r.menuShow().click();
    by(r.windowShown()!, 'Завершить показ').click();
    await run(10);
    expect(r.top()).toBeLessThan(BELOW);
  });

  /** The pen is drawing in the block in focus (on the canvas; in the input zone of a text block). */
  function draw(r: Awaited<ReturnType<typeof focused>>, kind: 'canvas' | 'text') {
    const y = kind === 'text' ? 700 : 400;
    const pen = { pointerId: 100, pointerType: 'pen', clientX: 600, clientY: y, pressure: 0.5, tiltX: 0, tiltY: 0, buttons: 1, timeStamp: 5000 };
    nodes['work']!.fire('pointerdown', pen);
    expect(r.get('gesture')).toBeTruthy();
    return () => nodes['work']!.fire('pointerup', { ...pen, timeStamp: 5100 });
  }

  /** Starts or ends the show, as the window of the show does. */
  async function toggleShow(r: Awaited<ReturnType<typeof focused>>, live: boolean) {
    const control = r.get<{ start(): Promise<void>; end(): Promise<void> }>('showControl');
    await (live ? control.start() : control.end());
    await run(10);
  }

  const CASES = [
    ['canvas', 'starts'],
    ['canvas', 'ends'],
    ['text', 'starts'],
    ['text', 'ends'],
  ] as const;

  it.each(CASES)('%s: a show that %s during a stroke moves the block once the stroke is over, not under the pen', async (kind, change) => {
    vi.stubGlobal('confirm', () => true);
    const live = change === 'starts';
    const r = await focused(!live, kind);
    const before = r.top();
    const penUp = draw(r, kind);
    await toggleShow(r, live);
    expect(shown(r.pultRoot)).toBe(live);
    nextFrame();
    expect(r.top()).toBe(before);
    penUp();
    nextFrame();
    if (live) expect(r.top()).toBeGreaterThanOrEqual(BELOW);
    else expect(r.top()).toBeLessThan(BELOW);
  });

  it('a stroke broken off by "Отменить" lets the block move too', async () => {
    const r = await focused(false, 'canvas');
    draw(r, 'canvas');
    await toggleShow(r, true);
    by(nodes['column']!, 'Отменить').click();
    nextFrame();
    expect(r.top()).toBeGreaterThanOrEqual(BELOW);
  });

  it('the block is placed anew only once: later strokes leave the camera where it is', async () => {
    const r = await focused(false, 'canvas');
    const penUp = draw(r, 'canvas');
    await toggleShow(r, true);
    penUp();
    nextFrame();
    const elsewhere = { x: 1, y: 2, scale: 3 };
    Reflect.set(r.app, 'pageCam', elsewhere);
    nextFrame();
    expect(r.get<Camera>('pageCam')).toBe(elsewhere);
  });

  it('a finger scroll of a text block stops below the pult', async () => {
    const r = await focused(true, 'text');
    Reflect.get(App.prototype, 'onInput').call(r.app, { type: 'pan', dx: 0, dy: -500 });
    Reflect.get(App.prototype, 'onInput').call(r.app, { type: 'pan', dx: 0, dy: 500 });
    expect(r.top()).toBeGreaterThanOrEqual(BELOW);
  });
});
