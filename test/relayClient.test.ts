// Step 9.2: the client of the push-presentation relay (Р-9.1): every call of the API and the parsing
// of the answers, typed errors (no network, wrong key, ended show, too big frame…), the live channel
// (WebSocket) with reconnection and the fallback poll of the list. A fake fetch and a fake WebSocket.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RelayError,
  createRelayClient,
  relayBaseUrl,
  type LiveState,
  type RelayClient,
  type SocketLike,
} from '../src/app/relayClient';

const BASE = 'https://relay.example.workers.dev';

interface Call {
  url: string;
  init: RequestInit;
}

/** Fake fetch: answers are taken from the queue (or the function) in order; every call is recorded. */
function fakeFetch(...answers: (Response | Error | ((c: Call) => Response | Error))[]) {
  const calls: Call[] = [];
  const queue = [...answers];
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    const out = typeof next === 'function' ? next(call) : next;
    if (out instanceof Error) throw out;
    return out.clone();
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const emptyRes = (status: number) => new Response(null, { status });

function client(f: typeof fetch, extra: { WebSocket?: null | (new (url: string) => SocketLike) } = {}): RelayClient {
  return createRelayClient({ baseUrl: BASE, fetch: f, WebSocket: extra.WebSocket ?? null });
}

async function errorOf(p: Promise<unknown>): Promise<RelayError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(RelayError);
    return e as RelayError;
  }
  throw new Error('no error');
}

describe('API calls', () => {
  it('createShow: POST /shows with the owner key, answer parsed', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ id: 'AAAA', secret: 'BBBB', expiresAt: 1234 }, 201));
    const show = await client(fn).createShow('owner-key');
    expect(show).toEqual({ id: 'AAAA', secret: 'BBBB', expiresAt: 1234 });
    expect(calls[0]!.url).toBe(`${BASE}/shows`);
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toEqual({ Authorization: 'Bearer owner-key' });
  });

  it('sendFrame: PUT of the PNG with the show secret, number and time back', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ n: 3, t: 99 }));
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const out = await client(fn).sendFrame('show-id', 'show-secret', png);
    expect(out).toEqual({ n: 3, t: 99 });
    expect(calls[0]!.url).toBe(`${BASE}/shows/show-id/frames`);
    expect(calls[0]!.init.method).toBe('PUT');
    expect(calls[0]!.init.headers).toEqual({ Authorization: 'Bearer show-secret', 'Content-Type': 'image/png' });
    expect(calls[0]!.init.body).toBe(png);
  });

  it('sendFrame takes a Blob too', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ n: 1, t: 1 }));
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    await client(fn).sendFrame('id', 's', blob);
    expect(calls[0]!.init.body).toBe(blob);
  });

  it('listFrames: GET without a secret, frames and the ended flag', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ frames: [{ n: 1, t: 10, size: 100 }, { n: 2, t: 20, size: 200 }], ended: false }));
    const list = await client(fn).listFrames('show-id');
    expect(list).toEqual({ frames: [{ n: 1, t: 10, size: 100 }, { n: 2, t: 20, size: 200 }], ended: false });
    expect(calls[0]!.url).toBe(`${BASE}/shows/show-id`);
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.headers).toBeUndefined();
  });

  it('frameUrl: the address of the image, no request', () => {
    const { fn, calls } = fakeFetch(emptyRes(200));
    expect(client(fn).frameUrl('show-id', 7)).toBe(`${BASE}/shows/show-id/frames/7`);
    expect(calls).toHaveLength(0);
  });

  it('endShow: DELETE with the show secret', async () => {
    const { fn, calls } = fakeFetch(emptyRes(204));
    await client(fn).endShow('show-id', 'show-secret');
    expect(calls[0]!.url).toBe(`${BASE}/shows/show-id`);
    expect(calls[0]!.init.method).toBe('DELETE');
    expect(calls[0]!.init.headers).toEqual({ Authorization: 'Bearer show-secret' });
  });

  it('endShow: a show that is already gone counts as ended, no error', async () => {
    const { fn } = fakeFetch(emptyRes(404));
    await expect(client(fn).endShow('id', 's')).resolves.toBeUndefined();
  });

  it('ids are escaped in the path', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ frames: [], ended: false }));
    await client(fn).listFrames('a/b?c');
    expect(calls[0]!.url).toBe(`${BASE}/shows/a%2Fb%3Fc`);
  });

  it('a trailing slash of the base address is dropped', async () => {
    const { fn, calls } = fakeFetch(jsonRes({ frames: [], ended: false }));
    await createRelayClient({ baseUrl: `${BASE}//`, fetch: fn, WebSocket: null }).listFrames('x');
    expect(calls[0]!.url).toBe(`${BASE}/shows/x`);
  });
});

describe('typed errors', () => {
  const cases: [string, Response | Error, string, number | undefined][] = [
    ['no network (fetch throws)', new TypeError('Failed to fetch'), 'offline', undefined],
    ['401: wrong owner key', emptyRes(401), 'unauthorized', 401],
    ['403: wrong show secret', emptyRes(403), 'forbidden', 403],
    ['404: no such show', emptyRes(404), 'ended', 404],
    ['410: the show is gone', emptyRes(410), 'ended', 410],
    ['413: frame too big', emptyRes(413), 'too_large', 413],
    ['409 with too_many_frames', jsonRes({ error: 'too_many_frames' }, 409), 'too_many_frames', 409],
    ['409 of another kind', jsonRes({ error: 'x' }, 409), 'other', 409],
    ['415', emptyRes(415), 'other', 415],
    ['500', emptyRes(500), 'other', 500],
  ];

  for (const [name, answer, kind, status] of cases) {
    it(`${name} → ${kind}`, async () => {
      const calls = [
        (c: RelayClient) => c.createShow('k'),
        (c: RelayClient) => c.sendFrame('i', 's', new Uint8Array(1)),
        (c: RelayClient) => c.listFrames('i'),
      ];
      for (const call of calls) {
        const { fn } = fakeFetch(answer);
        const err = await errorOf(call(client(fn)));
        expect(err.kind).toBe(kind);
        expect(err.status).toBe(status);
      }
    });
  }

  it('endShow: errors other than a gone show are thrown', async () => {
    expect((await errorOf(client(fakeFetch(emptyRes(403)).fn).endShow('i', 's'))).kind).toBe('forbidden');
    expect((await errorOf(client(fakeFetch(new TypeError('x')).fn).endShow('i', 's'))).kind).toBe('offline');
  });

  it('a bad answer (not JSON, wrong shape) is "other"', async () => {
    expect((await errorOf(client(fakeFetch(new Response('<html>', { status: 200 })).fn).createShow('k'))).kind).toBe('other');
    expect((await errorOf(client(fakeFetch(jsonRes({ id: 1 })).fn).createShow('k'))).kind).toBe('other');
    expect((await errorOf(client(fakeFetch(jsonRes({ n: '1' })).fn).sendFrame('i', 's', new Uint8Array(1)))).kind).toBe('other');
    expect((await errorOf(client(fakeFetch(jsonRes({ frames: [{ n: 1 }] })).fn).listFrames('i'))).kind).toBe('other');
    expect((await errorOf(client(fakeFetch(jsonRes({ nope: true })).fn).listFrames('i'))).kind).toBe('other');
  });

  it('no relay address: not_configured, and nothing is sent', async () => {
    const { fn, calls } = fakeFetch(emptyRes(200));
    const c = createRelayClient({ baseUrl: '', fetch: fn, WebSocket: null });
    expect((await errorOf(c.createShow('k'))).kind).toBe('not_configured');
    expect((await errorOf(c.listFrames('i'))).kind).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });

  it('frameUrl without a relay address: an explicit not_configured, never a relative path', () => {
    const c = createRelayClient({ baseUrl: '', fetch: fakeFetch(emptyRes(200)).fn, WebSocket: null });
    let caught: unknown;
    try {
      c.frameUrl('show-id', 7);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RelayError);
    expect((caught as RelayError).kind).toBe('not_configured');
    // With the address it is still the absolute address of the frame.
    expect(client(fakeFetch(emptyRes(200)).fn).frameUrl('show-id', 7)).toBe(`${BASE}/shows/show-id/frames/7`);
  });

  it('retryable: the network and 5xx, not the others', () => {
    expect(new RelayError('offline').retryable).toBe(true);
    expect(new RelayError('other', 503).retryable).toBe(true);
    expect(new RelayError('other', 415).retryable).toBe(false);
    for (const k of ['unauthorized', 'forbidden', 'ended', 'too_large', 'too_many_frames', 'not_configured'] as const) {
      expect(new RelayError(k, 400).retryable).toBe(false);
    }
  });
});

describe('address of the relay in the build', () => {
  it('VITE_RELAY_URL wins, trailing slashes dropped; dev falls back to a local wrangler; production to none', () => {
    expect(relayBaseUrl({ VITE_RELAY_URL: 'https://r.example.dev//', DEV: false })).toBe('https://r.example.dev');
    expect(relayBaseUrl({ VITE_RELAY_URL: '  https://r.example.dev ', DEV: true })).toBe('https://r.example.dev');
    expect(relayBaseUrl({ DEV: true })).toBe('http://localhost:8787');
    expect(relayBaseUrl({ VITE_RELAY_URL: '', DEV: false })).toBe('');
    expect(relayBaseUrl({})).toBe('');
  });
});

// --- live channel ---

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  sent: string[] = [];
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  // test side
  open() {
    this.onopen?.({});
  }
  say(msg: unknown) {
    this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }
  drop() {
    this.onclose?.({});
  }
}

const last = () => FakeSocket.all[FakeSocket.all.length - 1]!;

describe('live channel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function listing(...ns: number[]) {
    return jsonRes({ frames: ns.map((n) => ({ n, t: n * 10, size: 1 })), ended: false });
  }

  function follow(fetchFn: typeof fetch, opts: Parameters<RelayClient['subscribe']>[2] = {}) {
    const frames: { n: number; t: number }[] = [];
    const states: LiveState[] = [];
    let ended = 0;
    const stop = createRelayClient({ baseUrl: BASE, fetch: fetchFn, WebSocket: FakeSocket }).subscribe(
      'show-id',
      { onFrame: (f) => frames.push(f), onEnded: () => ended++, onState: (s) => states.push(s) },
      opts,
    );
    return { frames, states, stop, ended: () => ended };
  }

  it('connects to the live address (https becomes wss)', () => {
    const { fn } = fakeFetch(listing());
    follow(fn);
    expect(last().url).toBe('wss://relay.example.workers.dev/shows/show-id/live');
    const http = createRelayClient({ baseUrl: 'http://localhost:8787', fetch: fn, WebSocket: FakeSocket });
    http.subscribe('x', { onFrame() {}, onEnded() {} });
    expect(last().url).toBe('ws://localhost:8787/shows/x/live');
  });

  it('a frame message is reported once, in order; unknown and "pong" messages are ignored', async () => {
    const { fn } = fakeFetch(listing());
    const v = follow(fn);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    last().say({ type: 'frame', n: 1, t: 10 });
    last().say({ type: 'frame', n: 1, t: 10 });
    last().say('pong');
    last().say({ type: 'something' });
    last().say('not json {');
    last().say({ type: 'frame', n: 2, t: 20 });
    expect(v.frames).toEqual([{ n: 1, t: 10 }, { n: 2, t: 20 }]);
    expect(v.states).toEqual(['connecting', 'live']);
  });

  it('"since" skips the frames the viewer already has', async () => {
    const { fn } = fakeFetch(listing(1, 2, 3));
    const v = follow(fn, { since: 2 });
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(v.frames).toEqual([{ n: 3, t: 30 }]);
  });

  it('on connect the list is read: frames that came before the connection are reported', async () => {
    const { fn, calls } = fakeFetch(listing(1, 2));
    const v = follow(fn);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls[0]!.url).toBe(`${BASE}/shows/show-id`);
    expect(v.frames).toEqual([{ n: 1, t: 10 }, { n: 2, t: 20 }]);
  });

  it('a gap in the numbers is filled from the list', async () => {
    const { fn } = fakeFetch(listing(1), listing(1, 2, 3, 4));
    const v = follow(fn);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(v.frames).toEqual([{ n: 1, t: 10 }]);
    last().say({ type: 'frame', n: 4, t: 40 });
    await vi.advanceTimersByTimeAsync(0);
    expect(v.frames.map((f) => f.n)).toEqual([1, 2, 3, 4]);
  });

  it('"ended" message: reported once, the socket is closed, no reconnection', async () => {
    const { fn } = fakeFetch(listing());
    const v = follow(fn);
    const ws = last();
    ws.open();
    ws.say({ type: 'ended' });
    ws.drop();
    expect(v.ended()).toBe(1);
    expect(ws.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('a dropped connection: the list is polled meanwhile, the socket is opened again, with growing waits', async () => {
    const { fn, calls } = fakeFetch(listing());
    const v = follow(fn, { pollMs: 5000, backoffMs: [1000, 2000, 4000] });
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    const polled = () => calls.length;
    const base = polled();

    last().drop();
    await vi.advanceTimersByTimeAsync(0);
    expect(v.states.at(-1)).toBe('polling');
    expect(polled()).toBe(base + 1); // polls at once
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // 1st wait: 1000
    expect(FakeSocket.all).toHaveLength(2);

    last().drop(); // never opened: the wait grows
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // 2nd wait: 2000
    expect(FakeSocket.all).toHaveLength(3);

    last().drop();
    await vi.advanceTimersByTimeAsync(4000); // 3rd: 4000
    expect(FakeSocket.all).toHaveLength(4);
    last().drop();
    await vi.advanceTimersByTimeAsync(4000); // the last wait repeats
    expect(FakeSocket.all).toHaveLength(5);
  });

  it('fallback poll: frames that appear while the socket is down are reported', async () => {
    const answers = [listing(), listing(1), listing(1), listing(1, 2)];
    let i = 0;
    const { fn } = fakeFetch(() => answers[Math.min(i++, answers.length - 1)]!.clone());
    const v = follow(fn, { pollMs: 5000, backoffMs: [60_000] });
    last().open();
    await vi.advanceTimersByTimeAsync(0); // on connect: empty list
    last().drop();
    await vi.advanceTimersByTimeAsync(0); // poll at once: frame 1
    expect(v.frames.map((f) => f.n)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(5000); // frame 1 again: not repeated
    expect(v.frames.map((f) => f.n)).toEqual([1]);
    await vi.advanceTimersByTimeAsync(5000); // frame 2
    expect(v.frames.map((f) => f.n)).toEqual([1, 2]);
  });

  it('reconnected: the polling stops, state is live, the missed frames come from the list', async () => {
    const answers = [listing(), listing(), listing(1, 2)];
    let i = 0;
    const { fn, calls } = fakeFetch(() => answers[Math.min(i++, answers.length - 1)]!.clone());
    const v = follow(fn, { pollMs: 5000, backoffMs: [1000] });
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    last().drop();
    await vi.advanceTimersByTimeAsync(1000);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(v.states.at(-1)).toBe('live');
    expect(v.frames.map((f) => f.n)).toEqual([1, 2]);
    const n = calls.length;
    await vi.advanceTimersByTimeAsync(30_000); // no more polling while live (the keep-alive pings do not fetch)
    expect(calls.length).toBe(n);
  });

  it('no WebSocket in the browser: only the poll, and it finds new frames', async () => {
    const answers = [listing(1), listing(1, 2)];
    let i = 0;
    const { fn } = fakeFetch(() => answers[Math.min(i++, answers.length - 1)]!.clone());
    const frames: number[] = [];
    const states: LiveState[] = [];
    createRelayClient({ baseUrl: BASE, fetch: fn, WebSocket: null }).subscribe(
      'id',
      { onFrame: (f) => frames.push(f.n), onEnded() {}, onState: (s) => states.push(s) },
      { pollMs: 3000 },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toEqual([1]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(frames).toEqual([1, 2]);
    expect(states).toEqual(['polling']);
  });

  it('the poll finds the show gone (404): reported as ended, everything stops', async () => {
    const { fn, calls } = fakeFetch(emptyRes(404));
    const frames: number[] = [];
    let ended = 0;
    createRelayClient({ baseUrl: BASE, fetch: fn, WebSocket: null }).subscribe('id', { onFrame: (f) => frames.push(f.n), onEnded: () => ended++ }, { pollMs: 1000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ended).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('the list says ended: reported as ended', async () => {
    const { fn } = fakeFetch(jsonRes({ frames: [], ended: true }));
    const v = follow(fn);
    last().open();
    await vi.advanceTimersByTimeAsync(0);
    expect(v.ended()).toBe(1);
  });

  it('network errors of the poll are survived: the next poll works', async () => {
    const answers: (Response | Error)[] = [new TypeError('offline'), new TypeError('offline'), listing(1)];
    let i = 0;
    const { fn } = fakeFetch(() => {
      const a = answers[Math.min(i++, answers.length - 1)]!;
      return a instanceof Response ? a.clone() : a;
    });
    const frames: number[] = [];
    createRelayClient({ baseUrl: BASE, fetch: fn, WebSocket: null }).subscribe('id', { onFrame: (f) => frames.push(f.n), onEnded() {} }, { pollMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(frames).toEqual([1]);
  });

  it('a socket that cannot even be created: poll and try later', async () => {
    const { fn } = fakeFetch(listing(1));
    let created = 0;
    class Broken {
      constructor() {
        created++;
        throw new Error('blocked');
      }
    }
    const frames: number[] = [];
    createRelayClient({ baseUrl: BASE, fetch: fn, WebSocket: Broken as unknown as new (url: string) => SocketLike }).subscribe(
      'id',
      { onFrame: (f) => frames.push(f.n), onEnded() {} },
      { backoffMs: [1000] },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toEqual([1]);
    await vi.advanceTimersByTimeAsync(2500);
    expect(created).toBe(3);
  });

  it('the stop function: socket closed, timers cleared, nothing reported afterwards', async () => {
    const { fn, calls } = fakeFetch(listing());
    const v = follow(fn, { pollMs: 1000, backoffMs: [1000] });
    const ws = last();
    ws.open();
    await vi.advanceTimersByTimeAsync(0);
    v.stop();
    expect(ws.closed).toBe(true);
    ws.say({ type: 'frame', n: 1, t: 1 });
    ws.drop();
    const n = calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(v.frames).toEqual([]);
    expect(calls.length).toBe(n);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('keep-alive: "ping" goes out on an open socket every interval, and not on a closed one', async () => {
    const { fn } = fakeFetch(listing());
    const v = follow(fn, { heartbeatMs: 10_000, backoffMs: [100_000] });
    const ws = last();
    ws.open();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(ws.sent).toEqual(['ping', 'ping']);
    ws.drop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.sent).toHaveLength(2);
    v.stop();
  });
});
