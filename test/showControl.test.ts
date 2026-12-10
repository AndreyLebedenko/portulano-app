// Step 9.3: the push presentation in the app — owner key, menus, restoring a show after a restart, the queue of
// frames (order, waiting without a network, growing pauses, refusals that do not repeat), ending a show, and that the
// key and the secret never reach the diagnostics or a toast. The relay, the timers and the screen are fakes (test/helpers/fakeShow.ts).

import { describe, expect, it } from 'vitest';
import { QUEUE_MAX, RETRY_MS } from '../src/app/frameQueue';
import { RelayError, type ShowInfo } from '../src/app/relayClient';
import { relayErrorText, statusText, viewerUrl } from '../src/app/showControl';
import { OWNER_KEY, SHOW_ID, SHOW_SECRET, harness, settle, type Harness } from './helpers/fakeShow';

const SHOW_KEY = 'show'; // MetaKey.show
const OWNER_META_KEY = 'showOwnerKey'; // MetaKey.showOwnerKey

async function started(h: Harness): Promise<void> {
  await h.control.start();
  await settle();
}

async function press(h: Harness, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    h.clock.tick += 10;
    await h.control.sendFrame();
  }
  await settle();
}

describe('owner key', () => {
  it('the first start asks for the key, the relay checks it by creating the show, a good key is saved on the device', async () => {
    const h = harness();
    expect(h.kv.has(OWNER_META_KEY)).toBe(false);
    await started(h);
    expect(h.keyPrompts).toEqual([{ retry: false }]);
    expect(h.client.createShow).toHaveBeenCalledWith(OWNER_KEY);
    expect(h.kv.get(OWNER_META_KEY)).toBe(OWNER_KEY);
    expect(h.control.view().live).toBe(true);
    // The show is on the device too (the secret stays here until the end).
    expect(h.kv.get(SHOW_KEY)).toMatchObject({ id: SHOW_ID, secret: SHOW_SECRET, sent: 0 });
  });

  it('the next show does not ask again', async () => {
    const h = harness();
    await started(h);
    h.confirmAnswer.value = true;
    await h.control.end();
    await started(h);
    expect(h.keyPrompts).toHaveLength(1);
    expect(h.client.createShow).toHaveBeenCalledTimes(2);
    expect(h.control.view().live).toBe(true);
  });

  it('a restarted app has the key: no question', async () => {
    const h = harness();
    await started(h);
    await h.control.end();
    h.restart();
    await h.control.restore();
    await started(h);
    expect(h.keyPrompts).toHaveLength(1);
  });

  it('401 on the saved key: it is forgotten and asked again; the new good key replaces it', async () => {
    const h = harness({ kv: new Map([[OWNER_META_KEY, 'OLD-KEY-CHANGED-ON-THE-RELAY']]) });
    await h.control.restore();
    h.keyAnswers.splice(0, h.keyAnswers.length, OWNER_KEY);
    await started(h);
    expect(h.client.createShow.mock.calls.map((c) => c[0])).toEqual(['OLD-KEY-CHANGED-ON-THE-RELAY', OWNER_KEY]);
    expect(h.keyPrompts).toEqual([{ retry: true }]);
    expect(h.kv.get(OWNER_META_KEY)).toBe(OWNER_KEY);
    expect(h.control.view().live).toBe(true);
  });

  it('a wrong pasted key: asked again with the note; a cancel ends it with nothing saved and no show', async () => {
    const h = harness();
    h.keyAnswers.splice(0, h.keyAnswers.length, 'WRONG-KEY', null);
    await started(h);
    expect(h.keyPrompts).toEqual([{ retry: false }, { retry: true }]);
    expect(h.client.createShow).toHaveBeenCalledTimes(1);
    expect(h.kv.get(OWNER_META_KEY) ?? null).toBeNull();
    expect(h.control.view().live).toBe(false);
  });

  it('cancelling the first question does not call the relay', async () => {
    const h = harness();
    h.keyAnswers.splice(0, h.keyAnswers.length, null);
    await started(h);
    expect(h.client.createShow).not.toHaveBeenCalled();
    expect(h.control.view().live).toBe(false);
  });

  it('the pasted key is trimmed (a paste often brings a space or a line break)', async () => {
    const h = harness();
    h.keyAnswers.splice(0, h.keyAnswers.length, `  ${OWNER_KEY}\n`);
    await started(h);
    expect(h.client.createShow).toHaveBeenCalledWith(OWNER_KEY);
  });

  it('"Забыть ключ": the key is gone from the device, the next start asks; a show in progress goes on', async () => {
    const h = harness();
    await started(h);
    await h.control.forgetKey();
    expect(h.kv.get(OWNER_META_KEY) ?? null).toBeNull();
    expect(h.control.view().live).toBe(true);
    expect(h.control.diagLines().join('\n')).toContain('Ключ владельца реле: не задан');
    await h.control.end();
    h.keyAnswers.push(OWNER_KEY);
    await started(h);
    expect(h.keyPrompts).toHaveLength(2);
  });

  it('no network or another failure on start: a toast, no show, the pasted key is not saved yet', async () => {
    const h = harness();
    h.client.createShow.mockRejectedValueOnce(new RelayError('offline'));
    await started(h);
    expect(h.toasts.at(-1)).toBe('Показ не начат: нет связи с реле');
    expect(h.control.view().live).toBe(false);
    expect(h.kv.get(OWNER_META_KEY) ?? null).toBeNull();
  });
});

describe('the key and the secret never reach the diagnostics or a toast', () => {
  it('in any state of the show', async () => {
    const h = harness({ shareLink: true });
    const seen = () => [...h.toasts, ...h.control.diagLines(), ...h.menus.flatMap((m) => [...m.info, ...m.items.map((i) => i.label)])].join('\n');
    await started(h);
    await press(h, 2);
    await h.control.act('copyLink');
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('offline'));
    await press(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('too_large', 413));
    await press(h);
    await h.env.advance(RETRY_MS[0]!);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('forbidden', 403));
    await press(h);
    await h.control.forgetKey();
    h.client.createShow.mockRejectedValueOnce(new RelayError('unauthorized', 401));
    await started(h);
    for (const kind of ['offline', 'unauthorized', 'forbidden', 'ended', 'too_large', 'too_many_frames', 'not_configured', 'other'] as const) {
      h.toasts.push(relayErrorText(new RelayError(kind, 500)));
    }
    const text = seen();
    expect(text.length).toBeGreaterThan(100);
    expect(text).not.toContain(OWNER_KEY);
    expect(text).not.toContain(SHOW_SECRET);
    expect(text).not.toContain('OWNER-KEY');
    expect(text).not.toContain('SECRET');
  });

  it('the diagnostics says only that a key is set', async () => {
    const h = harness();
    expect(h.control.diagLines()).toContain('Ключ владельца реле: не задан');
    await started(h);
    expect(h.control.diagLines()).toContain('Ключ владельца реле: задан');
    expect(h.control.diagLines()[0]).toBe('Показ: идёт, 0 отправлено');
  });
});

describe('menu of "Показать"', () => {
  it('without a show "Показать" opens the menu "Начать показ" / "Поделиться кадром", no frame is taken', async () => {
    const h = harness();
    h.control.open();
    expect(h.captured).toHaveLength(0);
    expect(h.menus).toHaveLength(1);
    expect(h.menus[0]!.items).toEqual([
      { action: 'start', label: 'Начать показ' },
      { action: 'shareFrame', label: 'Поделиться кадром' },
    ]);
  });

  it('"Поделиться кадром" is the delivery of step 9.1 (the system share or a download)', async () => {
    const h = harness();
    await h.control.act('shareFrame');
    expect(h.sharedFrames).toBe(1);
    expect(h.client.sendFrame).not.toHaveBeenCalled();
  });

  it('during a show "Показать" opens the window and sends nothing; the window has the link, QR and the end', async () => {
    const h = harness({ shareLink: true });
    await started(h);
    h.menus.length = 0;
    h.control.open();
    await settle();
    expect([h.menus.length, h.captured.length, h.client.sendFrame.mock.calls.length]).toEqual([1, 0, 0]);
    h.menus.length = 0;
    await press(h);
    expect(h.menus).toHaveLength(0);
    expect(h.captured).toHaveLength(1);
    expect(h.client.sendFrame).toHaveBeenCalledWith(SHOW_ID, SHOW_SECRET, h.captured[0]);
    const m = h.control.menu();
    expect(m.items.map((i) => i.action)).toEqual(['copyLink', 'shareLink', 'qr', 'end']);
    expect(m.info).toEqual(['Показ идёт: 1 отправлено', `https://author.example/portulano-site/view.html#${SHOW_ID}`]);
  });

  it('starting a show opens its menu (the author needs the link next), with the link of the page the app runs on', async () => {
    const h = harness();
    await started(h);
    expect(h.menus).toHaveLength(1);
    expect(h.menus[0]!.info.at(-1)).toBe(`https://author.example/portulano-site/view.html#${SHOW_ID}`);
    expect(h.menus[0]!.items.map((i) => i.action)).toEqual(['copyLink', 'qr', 'end']); // no system share here
  });

  it('copy the link, show the QR', async () => {
    const h = harness();
    await started(h);
    await h.control.act('copyLink');
    expect(h.platform.copied).toEqual([`https://author.example/portulano-site/view.html#${SHOW_ID}`]);
    expect(h.toasts.at(-1)).toBe('Ссылка скопирована');
    h.platform.copyFails = true;
    await h.control.act('copyLink');
    expect(h.toasts.at(-1)).toMatch(/Не удалось скопировать/);
    await h.control.act('qr');
    expect(h.qr).toEqual([`https://author.example/portulano-site/view.html#${SHOW_ID}`]);
  });

  it('viewer link: next to the app page, whatever its file name, query or hash', () => {
    expect(viewerUrl('https://a.github.io/portulano-site/', 'ID')).toBe('https://a.github.io/portulano-site/view.html#ID');
    expect(viewerUrl('https://a.github.io/portulano-site/index.html?x=1#old', 'ID')).toBe('https://a.github.io/portulano-site/view.html#ID');
    expect(viewerUrl('http://localhost:5173/', 'ID')).toBe('http://localhost:5173/view.html#ID');
    expect(viewerUrl('http://192.168.1.5:4173/some/', 'ID')).toBe('http://192.168.1.5:4173/some/view.html#ID');
  });
});

describe('a show survives a restart of the app', () => {
  it('restored from the device: live again, the same secret goes with the next frame', async () => {
    const h = harness();
    await started(h);
    await press(h, 2);
    expect(h.control.view().sent).toBe(2);
    const control = h.restart(); // a new page of the app on the same device storage
    expect(control.view().live).toBe(false); // until it has read the device
    await control.restore();
    await settle();
    expect(control.view()).toMatchObject({ live: true, sent: 2, queued: 0 });
    expect(control.view().link).toBe(`https://author.example/portulano-site/view.html#${SHOW_ID}`);
    h.clock.tick += 5;
    await control.sendFrame();
    await settle();
    expect(h.client.sendFrame).toHaveBeenLastCalledWith(SHOW_ID, SHOW_SECRET, expect.anything());
    expect(control.view().sent).toBe(3);
  });

  it('a show that expired by its time is dropped with a toast and removed from the device', async () => {
    const h = harness();
    await started(h);
    h.clock.wall += 25 * 3600_000;
    const control = h.restart();
    await control.restore();
    expect(control.view().live).toBe(false);
    expect(h.toasts.at(-1)).toMatch(/закончился по сроку/);
    expect(h.kv.get(SHOW_KEY) ?? null).toBeNull();
    expect(h.client.listFrames).not.toHaveBeenCalled();
  });

  it('a show the relay says is over (ended on another device, or cleaned up) is dropped with a toast', async () => {
    const h = harness();
    await started(h);
    h.client.listFrames.mockRejectedValueOnce(new RelayError('ended', 404));
    const control = h.restart();
    await control.restore();
    expect(control.view().live).toBe(false);
    expect(h.toasts.at(-1)).toBe('Прежний показ уже завершён');
    expect(h.kv.get(SHOW_KEY) ?? null).toBeNull();
    // And by the flag of the list.
    await started(h);
    h.client.listFrames.mockResolvedValueOnce({ frames: [], ended: true });
    const again = h.restart();
    await again.restore();
    expect(again.view().live).toBe(false);
  });

  it('no network at the start: the show stays as it was', async () => {
    const h = harness();
    await started(h);
    await press(h);
    h.client.listFrames.mockRejectedValueOnce(new RelayError('offline'));
    const control = h.restart();
    await control.restore();
    expect(control.view()).toMatchObject({ live: true, sent: 1 });
    expect(h.toasts.at(-1)).not.toMatch(/завершён|закончился/);
  });

  it('the number of frames comes from the relay (the author may have sent from another tab)', async () => {
    const h = harness();
    await started(h);
    h.client.listFrames.mockResolvedValueOnce({ frames: [{ n: 1, t: 1, size: 1 }, { n: 2, t: 2, size: 1 }, { n: 3, t: 3, size: 1 }], ended: false });
    const control = h.restart();
    await control.restore();
    expect(control.view().sent).toBe(3);
    expect(h.kv.get(SHOW_KEY)).toMatchObject({ sent: 3 });
  });

  it('a damaged record is no show', async () => {
    const h = harness({ kv: new Map<string, unknown>([[SHOW_KEY, { id: 5, secret: null }]]) });
    await h.control.restore();
    expect(h.control.view().live).toBe(false);
  });

  it('a frame moves the expiry 24 hours past the answer of the relay and the device keeps it', async () => {
    const h = harness();
    await started(h);
    h.clock.wall += 10 * 3600_000;
    await press(h);
    const stored = h.kv.get(SHOW_KEY) as { expiresAt: number; sent: number };
    expect(stored.sent).toBe(1);
    expect(stored.expiresAt).toBe(h.clock.wall + 24 * 3600_000);
  });
});

describe('queue of frames', () => {
  it('without a network the frames wait, and when the network is back they go in the order they were taken, none lost', async () => {
    const h = harness();
    await started(h);
    const real = h.client.sendFrame.getMockImplementation()! as (...a: unknown[]) => Promise<unknown>;
    let up = false;
    h.client.sendFrame.mockImplementation(async (...a: unknown[]) => {
      if (!up) throw new RelayError('offline');
      return real(...a);
    });
    await press(h, 3);
    expect(h.accepted).toEqual([]);
    expect(h.control.view()).toMatchObject({ queued: 3, waiting: true, sent: 0 });
    up = true;
    await h.env.goOnline();
    await settle();
    expect(h.accepted).toEqual([1, 2, 3]);
    expect(h.control.view()).toMatchObject({ queued: 0, waiting: false, sent: 3 });
  });

  it('more frames pressed while the first waits go behind it (the order is not changed by a later success)', async () => {
    const h = harness();
    await started(h);
    const real = h.client.sendFrame.getMockImplementation()! as (...a: unknown[]) => Promise<unknown>;
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('offline'));
    await press(h); // frame 1 fails and waits
    await press(h); // frame 2 is pressed meanwhile
    expect(h.accepted).toEqual([]);
    h.client.sendFrame.mockImplementation(real);
    await h.env.advance(RETRY_MS[0]!);
    expect(h.accepted).toEqual([1, 2]);
  });

  it('retries after growing pauses, and the first pause again after a success', async () => {
    const h = harness();
    await started(h);
    const real = h.client.sendFrame.getMockImplementation()! as (...a: unknown[]) => Promise<unknown>;
    h.client.sendFrame.mockImplementation(async () => {
      throw new RelayError('offline');
    });
    await press(h);
    expect(h.env.delays).toEqual([RETRY_MS[0]]);
    await h.env.advance(RETRY_MS[0]!);
    await h.env.advance(RETRY_MS[1]!);
    await h.env.advance(RETRY_MS[2]!);
    expect(h.env.delays).toEqual(RETRY_MS.slice(0, 4));
    expect(h.client.sendFrame).toHaveBeenCalledTimes(4);
    // The pause stops growing at the last value.
    for (const ms of [...RETRY_MS.slice(3), RETRY_MS.at(-1)!]) await h.env.advance(ms);
    expect(h.env.delays.at(-1)).toBe(RETRY_MS.at(-1));
    expect(h.env.delays.slice(-2)).toEqual([RETRY_MS.at(-1), RETRY_MS.at(-1)]);
    h.client.sendFrame.mockImplementation(real);
    await h.env.advance(RETRY_MS.at(-1)!);
    expect(h.accepted).toEqual([1]);
    // After the success the next failure starts from the short pause again.
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('offline'));
    const before = h.env.delays.length;
    await press(h);
    expect(h.env.delays.slice(before)).toEqual([RETRY_MS[0]]);
  });

  it('a server error 5xx is repeated like a lost network', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('other', 503));
    await press(h);
    expect(h.control.view()).toMatchObject({ queued: 1, waiting: true });
    await h.env.advance(RETRY_MS[0]!);
    expect(h.accepted).toEqual([1]);
  });

  it('the wait ends at once when the browser says the network is back (the timer is cancelled)', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('offline'));
    await press(h);
    expect(h.env.pendingTimers).toBe(1);
    await h.env.goOnline();
    expect(h.accepted).toEqual([1]);
    expect(h.env.pendingTimers).toBe(0);
  });

  it('a frame that is too big is dropped with a toast that says so; the frames behind it go on, in order', async () => {
    const h = harness();
    await started(h);
    const real = h.client.sendFrame.getMockImplementation()! as (...a: unknown[]) => Promise<unknown>;
    h.client.sendFrame.mockImplementation(real);
    // Frame 1 is refused for good, 2 and 3 follow it.
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('too_large', 413));
    await press(h, 3);
    expect(h.accepted).toEqual([2, 3]);
    expect(h.toasts.filter((t) => t.startsWith('Кадр не отправлен: кадр больше предела реле'))).toHaveLength(1);
    expect(h.toasts.find((t) => t.startsWith('Кадр не отправлен'))).toMatch(/Остальные кадры уходят/);
    expect(h.control.view()).toMatchObject({ queued: 0, sent: 2, live: true });
    expect(h.control.diagLines()[0]).toContain('не отправлено: 1');
  });

  it('too many frames in the show: this frame is dropped and the author is told what to do', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('too_many_frames', 409));
    await press(h);
    expect(h.toasts.at(-1)).toMatch(/наибольшее число кадров/);
    expect(h.control.view().live).toBe(true);
    expect(h.control.view().queued).toBe(0);
  });

  it('the relay says the show is over: the show is reset, the queue behind is dropped and counted in the toast', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockImplementation(async () => {
      throw new RelayError('ended', 404);
    });
    await press(h, 3);
    expect(h.control.view().live).toBe(false);
    expect(h.control.view().queued).toBe(0);
    expect(h.toasts.at(-1)).toMatch(/Показ сброшен/);
    expect(h.kv.get(SHOW_KEY) ?? null).toBeNull();
  });

  it('the relay does not accept the secret: the show is reset with a toast', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('forbidden', 403));
    await press(h);
    expect(h.control.view().live).toBe(false);
    expect(h.toasts.at(-1)).toMatch(/реле не приняло секрет показа.*Показ сброшен/);
  });

  it('a refusal of another kind (415…) drops that frame with its status in the toast', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('other', 415));
    await press(h);
    expect(h.toasts.at(-1)).toBe('Кадр не отправлен: реле ответило ошибкой 415.');
    expect(h.control.view()).toMatchObject({ live: true, queued: 0 });
  });

  it('counts: sent and queued, while frames are in flight and waiting', async () => {
    const h = harness();
    await started(h);
    const real = h.client.sendFrame.getMockImplementation()! as (...a: unknown[]) => Promise<unknown>;
    let release!: () => void;
    h.client.sendFrame.mockImplementationOnce(
      (...a: unknown[]) =>
        new Promise((resolve) => {
          release = () => resolve(real(...a));
        }),
    );
    await press(h, 2);
    expect(h.control.view()).toMatchObject({ sent: 0, queued: 2, waiting: false });
    expect(statusText(h.control.view())).toBe('0 отправлено, 2 в очереди');
    release();
    await settle();
    expect(h.control.view()).toMatchObject({ sent: 2, queued: 0 });
    expect(statusText(h.control.view())).toBe('2 отправлено');
    expect(statusText({ sent: 3, queued: 2, waiting: true })).toBe('нет связи, 3 отправлено, 2 в очереди');
  });

  it('the queue is bounded: the frame over the limit is not taken and the author is told', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockImplementation(async () => {
      throw new RelayError('offline');
    });
    await press(h, QUEUE_MAX + 1);
    expect(h.control.view().queued).toBe(QUEUE_MAX);
    expect(h.toasts.at(-1)).toMatch(/В очереди уже 20 кадров/);
  });

  it('the time from the press to the answer of the relay is in the diagnostics', async () => {
    const h = harness();
    await started(h);
    expect(h.control.diagLines().join('\n')).not.toContain('Последний кадр на реле');
    h.client.sendFrame.mockImplementationOnce(async () => {
      h.clock.tick += 840; // the relay took this long
      return { n: 1, t: h.clock.wall };
    });
    h.clock.tick += 100;
    await h.control.sendFrame();
    await settle();
    expect(h.control.diagLines()).toContain('Последний кадр на реле: №1, от нажатия до ответа реле 840 мс');
  });

  it('a frame that needed retries says so', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('offline'));
    await press(h);
    await h.env.advance(RETRY_MS[0]!);
    expect(h.control.diagLines().at(-1)).toMatch(/\(попыток 2\)$/);
  });
});

describe('what the pult is told', () => {
  it('the frame being taken, then the last delivered one; a second request meanwhile is not taken', async () => {
    const h = harness();
    await started(h);
    h.views.length = 0;
    const first = h.control.sendFrame();
    const second = h.control.sendFrame();
    await Promise.all([first, second]);
    await settle();
    expect(h.captured).toHaveLength(1);
    expect(h.views.map((v) => v.capturing)).toContain(true);
    expect(h.control.view()).toMatchObject({ capturing: false, frame: h.captured[0] });
  });

  it('only a delivered frame is kept: a waiting or refused one does not replace it', async () => {
    const h = harness();
    await started(h);
    await press(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('too_large', 413));
    await press(h);
    expect(h.control.view().frame).toBe(h.captured[0]);
    h.client.sendFrame.mockRejectedValue(new RelayError('offline'));
    await press(h);
    expect(h.control.view()).toMatchObject({ frame: h.captured[0], waiting: true });
  });

  it('the picture goes with the show: after the end, in the next show and after a restart there is none', async () => {
    const h = harness();
    await started(h);
    await press(h);
    await h.control.end();
    expect(h.control.view().frame).toBeNull();
    await started(h);
    expect(h.control.view().frame).toBeNull();
    await press(h);
    const control = h.restart();
    await control.restore();
    await settle();
    expect(control.view()).toMatchObject({ live: true, frame: null });
    expect(control.view().sent).toBeGreaterThan(0);
  });

  it('the picture goes when the relay says the show is over', async () => {
    const h = harness();
    await started(h);
    await press(h);
    h.client.sendFrame.mockRejectedValueOnce(new RelayError('ended', 404));
    await press(h);
    expect(h.control.view()).toMatchObject({ live: false, frame: null });
  });

  it('a screen that cannot be taken leaves nothing hanging', async () => {
    const h = harness();
    await started(h);
    Reflect.set(Reflect.get(h.control, 'd') as object, 'capture', async () => null);
    await h.control.sendFrame();
    expect(h.control.view()).toMatchObject({ capturing: false, queued: 0, frame: null });
  });
});

describe('ending the show', () => {
  it('asks first; "no" changes nothing', async () => {
    const h = harness();
    await started(h);
    h.confirmAnswer.value = false;
    await h.control.end();
    expect(h.confirmAnswer.asked).toEqual([0]);
    expect(h.client.endShow).not.toHaveBeenCalled();
    expect(h.control.view().live).toBe(true);
    expect(h.kv.get(SHOW_KEY)).toBeTruthy();
  });

  it('"yes": the relay is told with the secret, the state and the device record are cleared', async () => {
    const h = harness();
    await started(h);
    await press(h);
    await h.control.end();
    expect(h.client.endShow).toHaveBeenCalledWith(SHOW_ID, SHOW_SECRET);
    expect(h.control.view()).toMatchObject({ live: false, sent: 0, queued: 0, link: null });
    expect(h.kv.get(SHOW_KEY) ?? null).toBeNull();
    expect(h.toasts.at(-1)).toBe('Показ завершён, кадры у зрителей удалены');
    // "Показать" is the menu of the start again, a hold sends nothing.
    h.menus.length = 0;
    h.captured.length = 0;
    await h.control.sendFrame();
    expect(h.captured).toHaveLength(0);
    h.control.open();
    expect(h.menus[0]!.items[0]!.action).toBe('start');
  });

  it('the question names the frames that have not got through', async () => {
    const h = harness();
    await started(h);
    h.client.sendFrame.mockRejectedValue(new RelayError('offline'));
    await press(h, 2);
    await h.control.end();
    expect(h.confirmAnswer.asked).toEqual([2]);
    expect(h.control.view().queued).toBe(0); // the waiting frames are dropped with the show
    await h.env.advance(60_000);
    expect(h.control.view().live).toBe(false);
  });

  it('no network: the show is not ended, it goes on, the author is told', async () => {
    const h = harness();
    await started(h);
    h.client.endShow.mockRejectedValueOnce(new RelayError('offline'));
    await h.control.end();
    expect(h.control.view().live).toBe(true);
    expect(h.toasts.at(-1)).toMatch(/Показ не завершён: нет связи с реле/);
    await h.control.end();
    expect(h.control.view().live).toBe(false);
  });

  it('the answer to a frame that was in flight when the show ended does not bring the show back', async () => {
    const h = harness();
    await started(h);
    let release!: () => void;
    h.client.sendFrame.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ n: 1, t: h.clock.wall });
        }),
    );
    await press(h);
    await h.control.end();
    release();
    await settle();
    expect(h.control.view()).toMatchObject({ live: false, sent: 0 });
    expect(h.kv.get(SHOW_KEY) ?? null).toBeNull();
  });
});

describe('wording of failures', () => {
  it('relayErrorText: one phrase per kind, the status for the others', () => {
    expect(relayErrorText(new RelayError('offline'))).toBe('нет связи с реле');
    expect(relayErrorText(new RelayError('other', 500))).toBe('реле ответило ошибкой 500');
    expect(relayErrorText(new Error('x'))).toBe('неизвестная ошибка');
  });

  it('a started show gets the info of the relay unchanged', async () => {
    const h = harness();
    const info: ShowInfo = { id: 'ID-1', secret: 'S-1', expiresAt: h.clock.wall + 5 };
    h.client.createShow.mockResolvedValueOnce(info);
    await started(h);
    expect(h.kv.get(SHOW_KEY)).toEqual({ id: 'ID-1', secret: 'S-1', expiresAt: info.expiresAt, sent: 0 });
  });
});
