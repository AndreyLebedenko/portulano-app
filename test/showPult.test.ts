// The pult of a show (Р-9.1): the hold of the send button (app/holdGesture.ts, timers moved by hand, the real
// palm rejection) and what the pult draws and passes on (app/showPult.ts, the DOM is the fake of fakePanels.ts).
// The wiring in the app is in showPultApp.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, HoldGesture, type HoldSource } from '../src/app/holdGesture';
import { icon } from '../src/app/icons';
import type { ShowView } from '../src/app/showControl';
import { DONE_MS, LEAVE_SLOP_PX, ShowPult } from '../src/app/showPult';
import { PalmRejector, TOUCH_AFTER_PEN_MS } from '../src/input/palmRejection';
import { fakeNode, shown, type FakeNode } from './helpers/fakePanels';
import { png } from './helpers/fakeShow';

const HOLD_HINT = 'Удерживайте, чтобы отправить кадр';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function gesture() {
  const palm = new PalmRejector();
  const log: string[] = [];
  let ready = true;
  const hold = new HoldGesture({
    touchAllowed: (t) => palm.touchAllowed(t),
    ready: () => ready,
    filling: (on) => void log.push(on ? 'ring' : 'no ring'),
    fire: () => void log.push('fire'),
    hint: () => void log.push('hint'),
  });
  return { hold, palm, log, fires: () => log.filter((l) => l === 'fire').length, setReady: (v: boolean) => (ready = v) };
}

const SOURCES: HoldSource[] = ['touch', 'pen', 'mouse', 'key'];

describe('a hold of the send button', () => {
  it('is 0.6 s', () => {
    expect(HOLD_MS).toBe(600);
  });

  it.each(SOURCES)('%s: fires when the full time has passed and not a moment before, exactly once', (source) => {
    const g = gesture();
    g.hold.start(source, 1, 10_000);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(g.log).toEqual(['ring']);
    vi.advanceTimersByTime(1);
    expect(g.log).toEqual(['ring', 'no ring', 'fire']);
    vi.advanceTimersByTime(HOLD_MS * 5);
    g.hold.release(source, 1);
    expect(g.log).toEqual(['ring', 'no ring', 'fire']); // no second frame, no hint
  });

  it('released early: nothing is sent, the hint is given', () => {
    const g = gesture();
    g.hold.start('touch', 1, 10_000);
    vi.advanceTimersByTime(HOLD_MS - 1);
    g.hold.release('touch', 1);
    vi.advanceTimersByTime(HOLD_MS);
    expect(g.log).toEqual(['ring', 'no ring', 'hint']);
  });

  it('left or cancelled: nothing is sent and nothing is said', () => {
    for (const lose of ['cancel', 'abort'] as const) {
      const g = gesture();
      g.hold.start('touch', 1, 10_000);
      if (lose === 'cancel') g.hold.cancel('touch', 1);
      else g.hold.abort();
      g.hold.release('touch', 1);
      vi.advanceTimersByTime(HOLD_MS * 2);
      expect(g.log).toEqual(['ring', 'no ring']);
    }
  });

  it('a second press meanwhile changes nothing, nor does the end of another pointer', () => {
    const g = gesture();
    g.hold.start('touch', 1, 10_000);
    vi.advanceTimersByTime(300);
    g.hold.start('mouse', 2, 10_300);
    g.hold.release('mouse', 2);
    g.hold.cancel('touch', 2);
    g.hold.release('pen', 1);
    vi.advanceTimersByTime(300);
    expect(g.fires()).toBe(1);
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(g.fires()).toBe(1);
    expect(g.log).not.toContain('hint');
  });

  it('while the first finger stays down after firing, another one does not start; after it lifts a new hold works', () => {
    const g = gesture();
    g.hold.start('touch', 1, 10_000);
    vi.advanceTimersByTime(HOLD_MS);
    g.hold.start('touch', 2, 10_700);
    vi.advanceTimersByTime(HOLD_MS);
    expect(g.fires()).toBe(1);
    g.hold.release('touch', 1);
    g.hold.start('touch', 3, 12_000);
    vi.advanceTimersByTime(HOLD_MS);
    expect(g.fires()).toBe(2);
  });

  it('does not start while the button is not ready', () => {
    const g = gesture();
    g.setReady(false);
    g.hold.start('touch', 1, 10_000);
    vi.advanceTimersByTime(HOLD_MS);
    g.hold.release('touch', 1);
    expect(g.log).toEqual([]);
  });

  it('a finger does not start while the pen is on the sheet or within 300 ms after; the pen, the mouse and keys do', () => {
    for (const source of SOURCES) {
      const g = gesture();
      g.palm.penDown();
      g.hold.start(source, 1, 5000);
      vi.advanceTimersByTime(HOLD_MS);
      expect([source, g.fires()]).toEqual([source, source === 'touch' ? 0 : 1]);
    }
    const g = gesture();
    g.palm.penUp(5000);
    g.hold.start('touch', 1, 5000 + TOUCH_AFTER_PEN_MS - 1);
    g.hold.release('touch', 1);
    expect(g.log).toEqual([]); // not even the hint: a resting hand is not told off
    g.hold.start('touch', 2, 5000 + TOUCH_AFTER_PEN_MS);
    vi.advanceTimersByTime(HOLD_MS);
    expect(g.fires()).toBe(1);
  });

  it('the pen landing on the sheet breaks off the hold of a finger, not of the pen, the mouse or a key', () => {
    for (const source of SOURCES) {
      const g = gesture();
      g.hold.start(source, 1, 10_000);
      vi.advanceTimersByTime(300);
      g.palm.penDown();
      g.hold.penDown();
      vi.advanceTimersByTime(HOLD_MS);
      expect([source, g.fires()]).toEqual([source, source === 'touch' ? 0 : 1]);
    }
  });
});

const view = (v: Partial<ShowView> = {}): ShowView => ({ live: true, sent: 0, queued: 0, waiting: false, link: 'x', capturing: false, frame: null, ...v });

/** The button, 56 px square at (20, 80). */
const AT = { clientX: 48, clientY: 108 };

function pult() {
  vi.stubGlobal('document', { createElement: () => fakeNode() });
  const root = fakeNode();
  root.classList.add('hidden'); // as in index.html
  const palm = new PalmRejector();
  const calls: string[] = [];
  const toasts: string[] = [];
  const urls: string[] = [];
  const revoked: string[] = [];
  const p = new ShowPult({
    root: root as unknown as HTMLElement,
    touchAllowed: (t) => palm.touchAllowed(t),
    send: () => void calls.push('send'),
    open: () => void calls.push('open'),
    toast: (m) => void toasts.push(m),
    urls: { createObjectURL: () => (urls.push(`blob:${urls.length + 1}`), urls.at(-1)!), revokeObjectURL: (u) => void revoked.push(u) },
  });
  const [send, last] = root.children as [FakeNode, FakeNode];
  send.rect = { left: 20, top: 80, width: 56, height: 56 };
  const [thumb, blank, count, queue, offline] = last.children as [FakeNode & { src?: string }, FakeNode, FakeNode, FakeNode, FakeNode];
  const down = (init: Record<string, unknown> = {}) => send.fire('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, timeStamp: 10_000, ...AT, ...init });
  const move = (init: Record<string, unknown>) => send.fire('pointermove', { pointerId: 1, pointerType: 'touch', ...AT, ...init });
  const up = (init: Record<string, unknown> = {}) => send.fire('pointerup', { pointerId: 1, pointerType: 'touch', ...AT, ...init });
  p.render(view());
  return { p, root, send, last, thumb, blank, count, queue, offline, calls, toasts, urls, revoked, palm, down, move, up };
}

describe('the pult: the send button', () => {
  it('sends after a full hold, with the ring filling meanwhile', () => {
    const r = pult();
    r.down();
    expect(r.root.classList.contains('holding')).toBe(true);
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, r.root.classList.contains('holding')]).toEqual([['send'], false]);
    r.up();
    r.send.fire('lostpointercapture', { pointerId: 1, pointerType: 'touch' });
    expect([r.calls, r.toasts]).toEqual([['send'], []]);
  });

  it('a short tap and a click send nothing; the tap is answered with the hint', () => {
    const r = pult();
    r.down();
    vi.advanceTimersByTime(100);
    r.up();
    r.send.click();
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, r.toasts]).toEqual([[], [HOLD_HINT]]);
  });

  it('a finger that strays off the button loses the hold, even if it comes back; within the slop it does not', () => {
    const r = pult();
    r.down();
    r.move({ clientX: 76 + LEAVE_SLOP_PX });
    r.move({ clientX: 76 + LEAVE_SLOP_PX + 1 });
    r.move({});
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.calls).toEqual([]);
    r.up();

    r.down({ pointerId: 2 });
    r.move({ pointerId: 2, clientX: 76 + LEAVE_SLOP_PX, clientY: 80 - LEAVE_SLOP_PX });
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.calls).toEqual(['send']);
  });

  it.each([
    ['left', { clientX: 20 - LEAVE_SLOP_PX - 1 }],
    ['right', { clientX: 76 + LEAVE_SLOP_PX + 1 }],
    ['above', { clientY: 80 - LEAVE_SLOP_PX - 1 }],
    ['below', { clientY: 136 + LEAVE_SLOP_PX + 1 }],
  ])('lifted %s of the button without a move before: no frame, no hint', (_side, at) => {
    const r = pult();
    r.down();
    r.up(at);
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, r.toasts]).toEqual([[], []]);
  });

  it('pointercancel and a lost capture: no frame, no hint', () => {
    for (const type of ['pointercancel', 'lostpointercapture']) {
      const r = pult();
      r.down();
      r.send.fire(type, { pointerId: 1, pointerType: 'touch' });
      vi.advanceTimersByTime(HOLD_MS);
      expect([type, r.calls, r.toasts]).toEqual([type, [], []]);
    }
  });

  it('the right button of the mouse does not hold', () => {
    const r = pult();
    r.down({ pointerType: 'mouse', button: 2 });
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.calls).toEqual([]);
  });

  it('the palm: a finger is refused while the pen is on the sheet; the pen itself and the mouse hold', () => {
    const r = pult();
    r.palm.penDown();
    r.down();
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.calls).toEqual([]);
    for (const pointerType of ['pen', 'mouse']) {
      r.down({ pointerType });
      vi.advanceTimersByTime(HOLD_MS);
      r.up({ pointerType });
    }
    expect(r.calls).toEqual(['send', 'send']);
  });

  it('Enter and the space bar hold it: the repeats of the key do not add frames, an early release gives the hint', () => {
    for (const key of ['Enter', ' ']) {
      const r = pult();
      let prevented = 0;
      const press = (type: string, repeat = false) => r.send.fire(type, { key, repeat, timeStamp: 10_000, preventDefault: () => prevented++ });
      press('keydown');
      vi.advanceTimersByTime(300);
      press('keydown', true);
      vi.advanceTimersByTime(300);
      press('keydown', true);
      vi.advanceTimersByTime(HOLD_MS);
      press('keyup');
      expect([key, r.calls, r.toasts, prevented]).toEqual([key, ['send'], [], 4]); // no click of the button either
      press('keydown');
      vi.advanceTimersByTime(100);
      press('keyup');
      expect([r.calls, r.toasts]).toEqual([['send'], [HOLD_HINT]]);
    }
  });

  it('a repeat of a key pressed elsewhere does not start; another key does nothing; losing the focus breaks off', () => {
    const r = pult();
    r.send.fire('keydown', { key: 'Enter', repeat: true });
    r.send.fire('keydown', { key: 'a', repeat: false });
    vi.advanceTimersByTime(HOLD_MS);
    r.send.fire('keydown', { key: 'Enter', repeat: false });
    r.send.fire('blur');
    vi.advanceTimersByTime(HOLD_MS);
    expect(r.calls).toEqual([]);
  });

  it('a long press brings up no callout, menu or selection', () => {
    const r = pult();
    for (const type of ['touchstart', 'contextmenu', 'selectstart']) {
      const preventDefault = vi.fn();
      r.send.fire(type, { preventDefault });
      expect([type, preventDefault.mock.calls.length]).toEqual([type, 1]);
    }
  });

  it('the pen on the sheet and the app going to the background break the hold off', () => {
    const r = pult();
    r.down();
    r.p.penDown();
    vi.advanceTimersByTime(HOLD_MS);
    r.up();
    r.down({ pointerType: 'pen' });
    r.p.abort();
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, r.toasts]).toEqual([[], []]);
  });

  it('while a frame is being taken a hold does not start', () => {
    const r = pult();
    r.p.render(view({ capturing: true }));
    r.down();
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, r.root.classList.contains('holding')]).toEqual([[], false]);
  });

  it('the show ending under the finger breaks the hold off', () => {
    const r = pult();
    r.down();
    r.p.render(view({ live: false }));
    vi.advanceTimersByTime(HOLD_MS);
    expect([r.calls, shown(r.root), r.root.classList.contains('holding')]).toEqual([[], false, false]);
  });

  it('wears the pictogram of the show', () => {
    expect(pult().send.innerHTML).toContain(icon('show'));
  });
});

describe('the pult: the last delivered frame and the state of the link', () => {
  it('a tap on it opens the window of the show and sends nothing', () => {
    const r = pult();
    r.last.click();
    expect(r.calls).toEqual(['open']);
  });

  it('without a picture (a restart, nothing sent yet): a stand-in with the number of frames', () => {
    const r = pult();
    r.p.render(view({ sent: 7 }));
    expect([shown(r.thumb), shown(r.blank), r.blank.textContent, r.count.textContent]).toEqual([false, true, '7', 'отправлено: 7']);
    expect(r.root.classList.contains('done')).toBe(false);
  });

  it('a delivered frame becomes the picture, with a check mark for a moment', () => {
    const r = pult();
    const a = png(1);
    r.p.render(view({ sent: 1, frame: a }));
    expect([r.thumb.src, shown(r.thumb), shown(r.blank), r.count.textContent]).toEqual(['blob:1', true, false, 'отправлено: 1']);
    expect(r.root.classList.contains('done')).toBe(true);
    vi.advanceTimersByTime(DONE_MS - 1);
    r.p.render(view({ sent: 1, frame: a })); // the same frame again: no new address, the mark is not restarted
    expect([r.urls.length, r.root.classList.contains('done')]).toEqual([1, true]);
    vi.advanceTimersByTime(1);
    expect(r.root.classList.contains('done')).toBe(false);
  });

  it('the address of a replaced picture is freed; when the show is over the picture goes and its address too', () => {
    const r = pult();
    r.p.render(view({ sent: 1, frame: png(1) }));
    r.p.render(view({ sent: 2, frame: png(2) }));
    expect([r.thumb.src, r.revoked]).toEqual(['blob:2', ['blob:1']]);
    r.p.render(view({ live: false }));
    expect([r.revoked, shown(r.thumb), shown(r.root), r.root.classList.contains('done')]).toEqual([['blob:1', 'blob:2'], false, false, false]);
  });

  it('on the way, a queue, no link: the last two are marked and cannot be missed', () => {
    const r = pult();
    const state = () => [
      shown(r.queue) ? r.queue.textContent : '',
      r.queue.classList.contains('alert'),
      shown(r.offline) ? r.offline.textContent : '',
      r.root.classList.contains('warn'),
      r.root.classList.contains('busy'),
    ];
    r.p.render(view());
    expect(state()).toEqual(['', false, '', false, false]);
    r.p.render(view({ capturing: true }));
    expect(state()).toEqual(['отправка…', false, '', false, true]);
    r.p.render(view({ queued: 1 }));
    expect(state()).toEqual(['отправка…', false, '', false, true]);
    r.p.render(view({ queued: 3 }));
    expect(state()).toEqual(['в очереди: 3', true, '', false, true]);
    r.p.render(view({ queued: 1, waiting: true }));
    expect(state()).toEqual(['в очереди: 1', true, 'нет связи', true, false]);
    expect(r.last.getAttribute('aria-label')).toBe('Окно показа: нет связи, 0 отправлено, 1 в очереди');
  });
});
