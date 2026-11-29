// Step 9.3: the page of a viewer — the ribbon from the start of the show, the rule for a new frame (the viewer is not
// interrupted), the end of the show, a show that is not found, the lost connection. The logic is in
// src/viewer/viewerModel.ts and viewerSession.ts; here with a fake client and, once, with the real client over a fake fetch and WebSocket.

import { describe, expect, it, vi } from 'vitest';
import { RelayError, createRelayClient, type LiveHandlers, type LiveOptions, type LiveState, type RelayClient, type SocketLike } from '../src/app/relayClient';
import { browserLanguages, dictionaries, en, pickLanguage, ru } from '../src/viewer/i18n';
import { ViewerModel, statusMessage as statusText } from '../src/viewer/viewerModel';
import { FIRST_READ_BACKOFF_MS, ViewerSession, parseShowId } from '../src/viewer/viewerSession';

/** Russian words, as the page shows them to a Russian browser (English: the test of the languages below). */
const statusMessage = (s: Parameters<typeof statusText>[0]) => statusText(s, ru);

const frame = (n: number) => ({ n, t: 1000 + n });
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

describe('ribbon and the open frame', () => {
  it('a viewer who joins in the middle sees the whole ribbon from the start, the last frame open', () => {
    const m = new ViewerModel();
    m.replace([frame(3), frame(1), frame(2)]);
    expect(m.frames.map((f) => f.n)).toEqual([1, 2, 3]);
    expect(m.selected).toBe(3);
    expect(m.hasNew).toBe(false);
  });

  it('looking at the last frame: a new frame takes its place on the screen', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2)]);
    m.add(frame(3));
    expect(m.selected).toBe(3);
    expect(m.hasNew).toBe(false);
    m.add(frame(4));
    expect(m.selected).toBe(4);
    expect(m.frames.map((f) => f.n)).toEqual([1, 2, 3, 4]);
  });

  it('an earlier frame is open: it stays open, the new one is only announced', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2), frame(3)]);
    m.select(1);
    m.add(frame(4));
    expect(m.selected).toBe(1);
    expect(m.hasNew).toBe(true);
    m.add(frame(5));
    expect(m.selected).toBe(1);
    expect(m.hasNew).toBe(true);
    expect(m.frames.map((f) => f.n)).toEqual([1, 2, 3, 4, 5]);
  });

  it('"Новый кадр →" opens the last frame and the announcement goes; so does a tap on the last thumbnail', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2)]);
    m.select(1);
    m.add(frame(3));
    m.showLatest();
    expect([m.selected, m.hasNew]).toEqual([3, false]);
    m.select(1);
    m.add(frame(4));
    expect(m.hasNew).toBe(true);
    m.select(4);
    expect([m.selected, m.hasNew]).toEqual([4, false]);
  });

  it('going back to the last frame, then a new one: it follows again', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2)]);
    m.select(1);
    m.select(2);
    m.add(frame(3));
    expect(m.selected).toBe(3);
  });

  it('the first frame of a show that had none is opened', () => {
    const m = new ViewerModel();
    m.replace([]);
    expect(m.selected).toBeNull();
    m.add(frame(1));
    expect(m.selected).toBe(1);
    expect(m.hasNew).toBe(false);
  });

  it('a frame already known (a repeated event, a reconnection) is ignored; a tap on a frame that is not there too', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2)]);
    const seen = vi.fn();
    m.onChange(seen);
    m.add(frame(2));
    m.add(frame(1));
    m.select(9);
    expect(seen).not.toHaveBeenCalled();
    expect(m.frames).toHaveLength(2);
  });

  it('listeners hear every change and can stop listening', () => {
    const m = new ViewerModel();
    const seen = vi.fn();
    const off = m.onChange(seen);
    m.replace([frame(1)]);
    m.add(frame(2));
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    m.add(frame(3));
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe('end of the show and a show that is not found', () => {
  it('ended: the ribbon is cleared, the message is the end, nothing brings the frames back', () => {
    const m = new ViewerModel();
    m.replace([frame(1), frame(2)]);
    m.select(1);
    m.add(frame(3));
    m.end();
    expect(m.frames).toEqual([]);
    expect([m.selected, m.hasNew, m.status]).toEqual([null, false, 'ended']);
    expect(statusMessage(m.status)).toBe('Показ завершён. Кадры удалены.');
    m.add(frame(4));
    m.replace([frame(1)]);
    m.setStatus('live');
    expect(m.frames).toEqual([]);
    expect(m.status).toBe('ended');
  });

  it('not found: its own message, no ribbon', () => {
    const m = new ViewerModel();
    m.notFound();
    expect([m.frames, m.status]).toEqual([[], 'not_found']);
    expect(statusMessage(m.status)).toMatch(/Показ не найден/);
    m.end(); // an ending after this changes nothing
    expect(m.status).toBe('not_found');
  });

  it('the states have their texts', () => {
    expect(statusMessage('connecting')).toBe('Подключение…');
    expect(statusMessage('offline')).toBe('Нет связи — переподключаюсь…');
    expect(statusMessage('live')).toBeNull();
  });
});

/** A client that answers from a script and remembers the subscription. */
function fakeClient(listAnswers: (ReturnType<typeof listOf> | Error)[]) {
  const answers = [...listAnswers];
  let handlers: LiveHandlers | null = null;
  let options: LiveOptions | undefined;
  const unsubscribe = vi.fn();
  const client = {
    listFrames: vi.fn(async () => {
      const a = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (a instanceof Error) throw a;
      return a;
    }),
    subscribe: vi.fn((_id: string, h: LiveHandlers, o?: LiveOptions) => {
      handlers = h;
      options = o;
      return unsubscribe;
    }),
  };
  return { client: client as unknown as Pick<RelayClient, 'listFrames' | 'subscribe'>, raw: client, handlers: () => handlers!, options: () => options, unsubscribe };
}
const listOf = (...ns: number[]) => ({ frames: ns.map(frame).map((f) => ({ ...f, size: 1 })), ended: false });

describe('session: connecting to a show', () => {
  it('reads the ribbon from the start, then follows the live channel from the last frame it has', async () => {
    const f = fakeClient([listOf(1, 2, 3)]);
    const m = new ViewerModel();
    await new ViewerSession(f.client, ID, m, { sleep: async () => {}, hasSocket: true }).start();
    expect(m.frames.map((x) => x.n)).toEqual([1, 2, 3]);
    expect(m.selected).toBe(3);
    expect(f.raw.subscribe).toHaveBeenCalledWith(ID, expect.any(Object), { since: 3 });
    f.handlers().onFrame(frame(4));
    expect([m.selected, m.frames.length]).toEqual([4, 4]);
    f.handlers().onEnded();
    expect(m.status).toBe('ended');
    expect(m.frames).toEqual([]);
  });

  it('a new frame while the viewer looks at an earlier one (events from the channel)', async () => {
    const f = fakeClient([listOf(1, 2)]);
    const m = new ViewerModel();
    await new ViewerSession(f.client, ID, m, { sleep: async () => {}, hasSocket: true }).start();
    m.select(1);
    f.handlers().onFrame(frame(3));
    expect([m.selected, m.hasNew]).toEqual([1, true]);
  });

  it('states of the channel: connecting, live, and the fallback poll is "no connection"', async () => {
    const f = fakeClient([listOf(1)]);
    const m = new ViewerModel();
    await new ViewerSession(f.client, ID, m, { sleep: async () => {}, hasSocket: true }).start();
    const set = (s: LiveState) => f.handlers().onState!(s);
    set('connecting');
    expect(m.status).toBe('connecting');
    set('live');
    expect(m.status).toBe('live');
    set('polling');
    expect(m.status).toBe('offline');
    expect(statusMessage(m.status)).toBe('Нет связи — переподключаюсь…');
    set('live');
    expect(m.status).toBe('live');
    expect(m.frames).toHaveLength(1); // the ribbon stays while the connection is down
  });

  it('a browser without WebSocket polls by design: that is not a lost connection', async () => {
    const f = fakeClient([listOf(1)]);
    const m = new ViewerModel();
    await new ViewerSession(f.client, ID, m, { sleep: async () => {}, hasSocket: false }).start();
    f.handlers().onState!('polling');
    expect(m.status).toBe('live');
  });

  it('the show is not found: the relay answers 404, or says it ended', async () => {
    for (const answer of [new RelayError('ended', 404), { frames: [], ended: true }]) {
      const f = fakeClient([answer]);
      const m = new ViewerModel();
      await new ViewerSession(f.client, ID, m, { sleep: async () => {} }).start();
      expect(m.status).toBe('not_found');
      expect(f.raw.subscribe).not.toHaveBeenCalled();
    }
  });

  it('no relay address in the build: an error page, no attempts', async () => {
    const f = fakeClient([new RelayError('not_configured')]);
    const m = new ViewerModel();
    await new ViewerSession(f.client, ID, m, { sleep: async () => {} }).start();
    expect(m.status).toBe('error');
    expect(f.raw.listFrames).toHaveBeenCalledTimes(1);
  });

  it('no network at the first reading: "no connection", tries again after growing pauses until the ribbon comes', async () => {
    const f = fakeClient([new RelayError('offline'), new RelayError('offline'), new RelayError('other', 503), listOf(1, 2)]);
    const m = new ViewerModel();
    const sleeps: number[] = [];
    const statuses: string[] = [];
    m.onChange(() => statuses.push(m.status));
    await new ViewerSession(f.client, ID, m, { sleep: async (ms) => void sleeps.push(ms), hasSocket: true }).start();
    expect(sleeps).toEqual(FIRST_READ_BACKOFF_MS.slice(0, 3));
    expect(statuses[0]).toBe('offline');
    expect(m.frames.map((x) => x.n)).toEqual([1, 2]);
    expect(f.raw.subscribe).toHaveBeenCalledTimes(1);
  });

  it('stopped while reading: nothing is subscribed', async () => {
    let release!: () => void;
    const f = fakeClient([listOf(1)]);
    f.raw.listFrames.mockImplementationOnce(() => new Promise((r) => (release = () => r(listOf(1)))));
    const m = new ViewerModel();
    const s = new ViewerSession(f.client, ID, m, { sleep: async () => {} });
    const started = s.start();
    s.stop();
    release();
    await started;
    expect(f.raw.subscribe).not.toHaveBeenCalled();
  });

  it('stopped after connecting: the subscription is cancelled', async () => {
    const f = fakeClient([listOf(1)]);
    const s = new ViewerSession(f.client, ID, new ViewerModel(), { sleep: async () => {} });
    await s.start();
    s.stop();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('the link', () => {
  it('view.html#<id>: only a 22-character id of the relay is an id', () => {
    expect(parseShowId(`#${ID}`)).toBe(ID);
    expect(parseShowId('#abcdefghijklmnopqrstuv')).toBe('abcdefghijklmnopqrstuv');
    expect(parseShowId(`#${'-_'.repeat(11)}`)).toBe('-_'.repeat(11)); // base64url uses - and _
    expect(parseShowId('')).toBeNull();
    expect(parseShowId('#')).toBeNull();
    expect(parseShowId('#short')).toBeNull();
    expect(parseShowId(`#${ID}x`)).toBeNull();
    expect(parseShowId('#AAAAAAAAAAAAAAAAAAAA/A')).toBeNull();
  });
});

describe('with the real client over a fake network', () => {
  class FakeSocket implements SocketLike {
    static all: FakeSocket[] = [];
    onopen: ((ev: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    constructor(readonly url: string) {
      FakeSocket.all.push(this);
    }
    send(): void {}
    close(): void {}
  }

  it('joins in the middle (3 frames), gets frame 4 from the channel while looking at frame 1, then the end', async () => {
    FakeSocket.all = [];
    const body = { frames: [1, 2, 3].map((n) => ({ n, t: n, size: 1 })), ended: false };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const client = createRelayClient({ baseUrl: 'https://relay.example', fetch: fetchFn, WebSocket: FakeSocket });
    const m = new ViewerModel();
    await new ViewerSession(client, ID, m, { hasSocket: true }).start();
    expect(m.frames.map((x) => x.n)).toEqual([1, 2, 3]);
    const ws = FakeSocket.all[0]!;
    expect(ws.url).toBe(`wss://relay.example/shows/${ID}/live`);
    ws.onopen!({});
    expect(m.status).toBe('live');
    m.select(1);
    ws.onmessage!({ data: JSON.stringify({ type: 'frame', n: 4, t: 4 }) });
    expect([m.selected, m.hasNew, m.frames.length]).toEqual([1, true, 4]);
    ws.onmessage!({ data: JSON.stringify({ type: 'ended' }) });
    expect(m.status).toBe('ended');
    expect(m.frames).toEqual([]);
  });

  it('a show that does not exist: the page says so and opens no channel', async () => {
    FakeSocket.all = [];
    const fetchFn = vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 })) as unknown as typeof fetch;
    const client = createRelayClient({ baseUrl: 'https://relay.example', fetch: fetchFn, WebSocket: FakeSocket });
    const m = new ViewerModel();
    await new ViewerSession(client, ID, m, { hasSocket: true }).start();
    expect(m.status).toBe('not_found');
    expect(FakeSocket.all).toHaveLength(0);
  });
});

describe('the language of the page', () => {
  it('the first language of the browser that we translate wins', () => {
    expect(pickLanguage(['ru'])).toBe('ru');
    expect(pickLanguage(['ru-RU', 'en-US'])).toBe('ru');
    expect(pickLanguage(['de', 'ru'])).toBe('ru'); // German is not translated: the next one counts
    expect(pickLanguage(['en-GB', 'ru'])).toBe('en'); // English comes first
    expect(pickLanguage(['fr-CA', 'de'])).toBe('en'); // nothing we know: English
    expect(pickLanguage(['uk', 'ru-UA'])).toBe('ru');
  });

  it('case, spaces and underscores do not matter; only the primary subtag does', () => {
    expect(pickLanguage(['RU-ru'])).toBe('ru');
    expect(pickLanguage(['Ru'])).toBe('ru');
    expect(pickLanguage([' ru_RU '])).toBe('ru');
    expect(pickLanguage(['EN-us', 'ru'])).toBe('en');
    expect(pickLanguage(['rus'])).toBe('en'); // not "ru": a different tag
    expect(pickLanguage(['russian'])).toBe('en');
    expect(pickLanguage([''])).toBe('en');
  });

  it('no languages at all: English', () => {
    expect(pickLanguage([])).toBe('en');
  });

  it('the list of the browser: navigator.languages, else the single navigator.language, else nothing', () => {
    expect(browserLanguages({ languages: ['de', 'ru'], language: 'de' })).toEqual(['de', 'ru']);
    expect(browserLanguages({ languages: [], language: 'ru-RU' })).toEqual(['ru-RU']);
    expect(browserLanguages({ language: 'ru' })).toEqual(['ru']);
    expect(browserLanguages({})).toEqual([]);
    expect(pickLanguage(browserLanguages({ languages: [], language: 'ru-RU' }))).toBe('ru');
  });

  it('the dictionaries are the two languages', () => {
    expect(dictionaries.ru).toBe(ru);
    expect(dictionaries.en).toBe(en);
  });

  it('the dictionaries have the same keys, and every text is filled (a function gives text for any number)', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ru).sort());
    for (const dict of [ru, en]) {
      for (const [key, value] of Object.entries(dict)) {
        const text = typeof value === 'function' ? (value as (...a: number[]) => string)(3, 7) : value;
        expect(text, key).toEqual(expect.any(String));
        expect((text as string).trim(), key).not.toBe('');
      }
    }
    expect(ru.thumbLabel(3)).toBe('Кадр 3');
    expect(ru.counter(2, 5)).toBe('Кадр 2 из 5');
    expect(en.thumbLabel(3)).toBe('Frame 3');
    expect(en.counter(2, 5)).toBe('Frame 2 of 5');
  });

  it('the model speaks English with the English dictionary', () => {
    expect(statusText('connecting', en)).toBe('Connecting…');
    expect(statusText('offline', en)).toBe('No connection — reconnecting…');
    expect(statusText('ended', en)).toBe('The show has ended. Frames deleted.');
    expect(statusText('not_found', en)).toMatch(/Show not found/);
    expect(statusText('error', en)).toMatch(/relay address is not set/);
    expect(statusText('live', en)).toBeNull();
    expect(statusText('not_found', ru)).toMatch(/Показ не найден/);
  });

  it('the model does not depend on the language: the same states, the same messages in either', () => {
    const states = ['connecting', 'live', 'offline', 'ended', 'not_found', 'error'] as const;
    for (const s of states) expect(statusText(s, en) === null).toBe(statusText(s, ru) === null);
  });
});
