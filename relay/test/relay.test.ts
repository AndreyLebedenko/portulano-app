import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { CHUNK_BYTES, CHUNK_KEY_SPAN, FRAMES_MAX, FRAME_MAX_BYTES, FRAME_NUMBER_MAX, SHOW_TTL_MS, checkChunkKeys } from '../src/config';
import { OWNER, auth, call, connectViewer, createShow, pngBytes, putFrame, sameBytes, stubOf } from './helpers';

const MISSING_ID = 'AAAAAAAAAAAAAAAAAAAAAA'; // well-formed id of a show that does not exist

describe('create a show (POST /shows)', () => {
  it('with the owner key: id and secret are 128-bit base64url, expiry is 24 hours ahead', async () => {
    const before = Date.now();
    const res = await call('/shows', { method: 'POST', headers: auth(OWNER) });
    expect(res.status).toBe(201);
    const show = (await res.json()) as { id: string; secret: string; expiresAt: number };
    expect(show.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(show.secret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(show.id).not.toBe(show.secret);
    expect(show.expiresAt).toBeGreaterThanOrEqual(before + SHOW_TTL_MS);
    expect(show.expiresAt).toBeLessThanOrEqual(Date.now() + SHOW_TTL_MS);
  });

  it('every show gets its own id and secret', async () => {
    const a = await createShow();
    const b = await createShow();
    expect(a.id).not.toBe(b.id);
    expect(a.secret).not.toBe(b.secret);
  });

  it('without the owner key: 401, and nothing is created', async () => {
    const res = await call('/shows', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('with a wrong owner key or a wrong header form: 401', async () => {
    expect((await call('/shows', { method: 'POST', headers: auth('wrong-key') })).status).toBe(401);
    expect((await call('/shows', { method: 'POST', headers: auth(OWNER + 'x') })).status).toBe(401);
    expect((await call('/shows', { method: 'POST', headers: { Authorization: OWNER } })).status).toBe(401);
    expect((await call('/shows', { method: 'POST', headers: { Authorization: `Basic ${OWNER}` } })).status).toBe(401);
  });

  it('the show secret is not an owner key', async () => {
    const show = await createShow();
    expect((await call('/shows', { method: 'POST', headers: auth(show.secret) })).status).toBe(401);
  });

  it('the secret is stored hashed, not as is', async () => {
    const show = await createShow();
    const row = await runInDurableObject(stubOf(show), (_o, state) =>
      state.storage.sql.exec<{ secret_hash: string }>('SELECT secret_hash FROM show').one(),
    );
    expect(row.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.secret_hash).not.toContain(show.secret);
  });

  it('closed when the relay has no owner key configured', async () => {
    const saved = env.OWNER_KEY;
    try {
      (env as { OWNER_KEY?: string }).OWNER_KEY = '';
      expect((await call('/shows', { method: 'POST', headers: auth('') })).status).toBe(401);
      expect((await call('/shows', { method: 'POST', headers: { Authorization: 'Bearer ' } })).status).toBe(401);
    } finally {
      (env as { OWNER_KEY?: string }).OWNER_KEY = saved;
    }
  });
});

describe('send a frame (PUT /shows/:id/frames)', () => {
  it('with the show secret: numbers from 1, time of the frame', async () => {
    const show = await createShow();
    const before = Date.now();
    const r1 = await putFrame(show, pngBytes(100, 1));
    expect(r1.status).toBe(200);
    const f1 = (await r1.json()) as { n: number; t: number };
    expect(f1.n).toBe(1);
    expect(f1.t).toBeGreaterThanOrEqual(before);
    expect(f1.t).toBeLessThanOrEqual(Date.now());
    const f2 = (await (await putFrame(show, pngBytes(100, 2))).json()) as { n: number; t: number };
    expect(f2.n).toBe(2);
    expect(f2.t).toBeGreaterThanOrEqual(f1.t);
  });

  it('a wrong secret: 403, nothing is stored', async () => {
    const show = await createShow();
    const res = await putFrame(show, pngBytes(100), 'not-the-secret');
    expect(res.status).toBe(403);
    expect(((await (await call(`/shows/${show.id}`)).json()) as { frames: unknown[] }).frames).toEqual([]);
  });

  it('no secret at all: 403, nothing is stored', async () => {
    const show = await createShow();
    const res = await call(`/shows/${show.id}/frames`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: pngBytes(100) });
    expect(res.status).toBe(403);
    expect(((await (await call(`/shows/${show.id}`)).json()) as { frames: unknown[] }).frames).toEqual([]);
  });

  it("another show's secret or the owner key: 403", async () => {
    const a = await createShow();
    const b = await createShow();
    expect((await putFrame(a, pngBytes(100), b.secret)).status).toBe(403);
    expect((await putFrame(a, pngBytes(100), OWNER)).status).toBe(403);
    expect(((await (await call(`/shows/${a.id}`)).json()) as { frames: unknown[] }).frames).toEqual([]);
  });

  it('a show that does not exist: 404', async () => {
    const res = await call(`/shows/${MISSING_ID}/frames`, { method: 'PUT', headers: auth('whatever'), body: pngBytes(100) });
    expect(res.status).toBe(404);
  });

  it('not a PNG (signature): 415', async () => {
    const show = await createShow();
    expect((await putFrame(show, new TextEncoder().encode('GIF89a not a png at all'))).status).toBe(415);
    expect((await putFrame(show, new Uint8Array(0))).status).toBe(415);
    expect((await putFrame(show, pngBytes(5))).status).toBe(415); // shorter than the signature
    const jpeg = pngBytes(200);
    jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
    expect((await putFrame(show, jpeg)).status).toBe(415);
    expect(((await (await call(`/shows/${show.id}`)).json()) as { frames: unknown[] }).frames).toEqual([]);
  });

  it('over the size limit: 413, and the limit itself passes', async () => {
    const show = await createShow();
    expect((await putFrame(show, pngBytes(FRAME_MAX_BYTES + 1))).status).toBe(413);
    expect(((await (await call(`/shows/${show.id}`)).json()) as { frames: unknown[] }).frames).toEqual([]);
    const ok = await putFrame(show, pngBytes(FRAME_MAX_BYTES));
    expect(ok.status).toBe(200);
    const back = new Uint8Array(await (await call(`/shows/${show.id}/frames/1`)).arrayBuffer());
    expect(sameBytes(back, pngBytes(FRAME_MAX_BYTES))).toBe(true);
  });

  it('over the size limit without a declared length (stream): 413', async () => {
    const show = await createShow();
    const big = pngBytes(FRAME_MAX_BYTES + 1);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let at = 0; at < big.length; at += 1 << 20) c.enqueue(big.slice(at, at + (1 << 20)));
        c.close();
      },
    });
    const res = await call(`/shows/${show.id}/frames`, {
      method: 'PUT',
      headers: auth(show.secret),
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect(res.status).toBe(413);
  });

  it('the frame count is limited: 409 after FRAMES_MAX', async () => {
    const show = await createShow();
    for (let i = 0; i < FRAMES_MAX; i++) expect((await putFrame(show, pngBytes(20, i + 1))).status).toBe(200);
    const res = await putFrame(show, pngBytes(20, 999));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'too_many_frames' });
    const list = (await (await call(`/shows/${show.id}`)).json()) as { frames: unknown[] };
    expect(list.frames).toHaveLength(FRAMES_MAX);
  });

  it('concurrent uploads get different numbers', async () => {
    const show = await createShow();
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => putFrame(show, pngBytes(50_000, i))));
    const ns = await Promise.all(results.map(async (r) => ((await r.json()) as { n: number }).n));
    expect([...ns].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('list and frames (GET)', () => {
  it('the list needs no secret: n, t, size of every frame, ended false', async () => {
    const show = await createShow();
    const sent: { n: number; t: number; size: number }[] = [];
    for (const size of [100, 2000, 70_000]) {
      const f = (await (await putFrame(show, pngBytes(size, size))).json()) as { n: number; t: number };
      sent.push({ n: f.n, t: f.t, size });
    }
    const res = await call(`/shows/${show.id}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ frames: sent, ended: false });
  });

  it('an empty show has an empty list', async () => {
    const show = await createShow();
    expect(await (await call(`/shows/${show.id}`)).json()).toEqual({ frames: [], ended: false });
  });

  it('a frame comes back with the same bytes, with a long immutable cache', async () => {
    const show = await createShow();
    const bytes = pngBytes(1234, 7);
    await putFrame(show, bytes);
    const res = await call(`/shows/${show.id}/frames/1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toContain('immutable');
    expect(res.headers.get('Cache-Control')).toContain('max-age=31536000');
    expect(sameBytes(new Uint8Array(await res.arrayBuffer()), bytes)).toBe(true);
  });

  it('a frame bigger than one stored part is put together from the parts, byte for byte', async () => {
    const show = await createShow();
    // K-5 weighs 3.3 MB; sizes around the part boundaries; the biggest allowed frame.
    const sizes = [3_300_000, CHUNK_BYTES - 1, CHUNK_BYTES, CHUNK_BYTES + 1, 3 * CHUNK_BYTES + 12345, FRAME_MAX_BYTES];
    for (const [i, size] of sizes.entries()) {
      const bytes = pngBytes(size, i + 11);
      expect((await putFrame(show, bytes)).status).toBe(200);
      const res = await call(`/shows/${show.id}/frames/${i + 1}`);
      expect(res.status).toBe(200);
      const back = new Uint8Array(await res.arrayBuffer());
      expect(back.length).toBe(size);
      expect(sameBytes(back, bytes)).toBe(true);
    }
  });

  it('big frames are stored as several rows, none bigger than one part', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(3 * CHUNK_BYTES + 5, 3));
    const rows = await runInDurableObject(stubOf(show), (_o, state) =>
      state.storage.sql.exec<{ k: number; len: number }>('SELECT k, length(data) AS len FROM chunks ORDER BY k').toArray(),
    );
    expect(rows.map((r) => r.len)).toEqual([CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES, 5]);
    expect(new Set(rows.map((r) => r.k)).size).toBe(4);
  });

  it('frames do not mix: each number gives its own bytes', async () => {
    const show = await createShow();
    const a = pngBytes(2 * CHUNK_BYTES + 10, 21);
    const b = pngBytes(2 * CHUNK_BYTES + 10, 22);
    await putFrame(show, a);
    await putFrame(show, b);
    expect(sameBytes(new Uint8Array(await (await call(`/shows/${show.id}/frames/1`)).arrayBuffer()), a)).toBe(true);
    expect(sameBytes(new Uint8Array(await (await call(`/shows/${show.id}/frames/2`)).arrayBuffer()), b)).toBe(true);
  });

  it('a frame that does not exist: 404', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(100));
    expect((await call(`/shows/${show.id}/frames/2`)).status).toBe(404);
    expect((await call(`/shows/${show.id}/frames/0`)).status).toBe(404);
    expect((await call(`/shows/${MISSING_ID}`)).status).toBe(404);
    expect((await call(`/shows/${MISSING_ID}/frames/1`)).status).toBe(404);
  });
});

describe('live channel (GET /shows/:id/live, WebSocket)', () => {
  it('every viewer is told about a new frame: type, number, time', async () => {
    const show = await createShow();
    const v1 = await connectViewer(show);
    const v2 = await connectViewer(show);
    const f = (await (await putFrame(show, pngBytes(100))).json()) as { n: number; t: number };
    expect(await v1.waitFor(1)).toEqual([{ type: 'frame', n: f.n, t: f.t }]);
    expect(await v2.waitFor(1)).toEqual([{ type: 'frame', n: f.n, t: f.t }]);
    const g = (await (await putFrame(show, pngBytes(100, 2))).json()) as { n: number; t: number };
    expect(await v1.waitFor(2)).toEqual([
      { type: 'frame', n: 1, t: f.t },
      { type: 'frame', n: 2, t: g.t },
    ]);
  });

  it('a rejected frame is not announced', async () => {
    const show = await createShow();
    const v = await connectViewer(show);
    await putFrame(show, pngBytes(100), 'wrong');
    await putFrame(show, new TextEncoder().encode('not png'));
    const f = (await (await putFrame(show, pngBytes(100))).json()) as { n: number; t: number };
    expect(await v.waitFor(1)).toEqual([{ type: 'frame', n: 1, t: f.t }]);
    expect(v.messages).toHaveLength(1);
  });

  it('the end of the show: viewers get "ended" and the connection is closed', async () => {
    const show = await createShow();
    const v = await connectViewer(show);
    expect((await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(show.secret) })).status).toBe(204);
    expect(await v.waitFor(1)).toEqual([{ type: 'ended' }]);
    expect((await v.closed).code).toBe(1000);
  });

  it('hibernation: the object is evicted from memory, the viewer still gets the frame', async () => {
    const show = await createShow();
    const v = await connectViewer(show);
    await evictDurableObject(stubOf(show));
    const f = (await (await putFrame(show, pngBytes(100))).json()) as { n: number; t: number };
    expect(await v.waitFor(1)).toEqual([{ type: 'frame', n: 1, t: f.t }]);
    await evictDurableObject(stubOf(show));
    expect((await call(`/shows/${show.id}/frames/1`)).status).toBe(200);
  });

  it('keep-alive "ping" is answered "pong"', async () => {
    const show = await createShow();
    const res = await call(`/shows/${show.id}/live`, { headers: { Upgrade: 'websocket' } });
    const ws = res.webSocket!;
    ws.accept();
    const reply = new Promise<string>((resolve) => ws.addEventListener('message', (e) => resolve(String(e.data))));
    ws.send('ping');
    expect(await reply).toBe('pong');
    ws.close();
  });

  it('a show that does not exist: 404; no Upgrade header: 426', async () => {
    const show = await createShow();
    expect((await call(`/shows/${MISSING_ID}/live`, { headers: { Upgrade: 'websocket' } })).status).toBe(404);
    expect((await call(`/shows/${show.id}/live`)).status).toBe(426);
  });
});

describe('end the show (DELETE /shows/:id)', () => {
  it('needs the show secret', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(100));
    expect((await call(`/shows/${show.id}`, { method: 'DELETE' })).status).toBe(403);
    expect((await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth('wrong') })).status).toBe(403);
    expect((await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(OWNER) })).status).toBe(403);
    expect((await call(`/shows/${show.id}/frames/1`)).status).toBe(200); // still alive
  });

  it('deletes the frames; every later request is 404; the object holds nothing', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(3 * CHUNK_BYTES, 4));
    const res = await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(show.secret) });
    expect(res.status).toBe(204);

    expect((await call(`/shows/${show.id}`)).status).toBe(404);
    expect((await call(`/shows/${show.id}/frames/1`)).status).toBe(404);
    expect((await putFrame(show, pngBytes(100))).status).toBe(404);
    expect((await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(show.secret) })).status).toBe(404);
    expect((await call(`/shows/${show.id}/live`, { headers: { Upgrade: 'websocket' } })).status).toBe(404);

    const left = await runInDurableObject(stubOf(show), async (_o, state) => ({
      tables: state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('show', 'frames', 'chunks')").toArray(),
      alarm: await state.storage.getAlarm(),
    }));
    expect(left.tables).toEqual([]);
    expect(left.alarm).toBeNull();
  });

  it('another show is not touched', async () => {
    const a = await createShow();
    const b = await createShow();
    await putFrame(a, pngBytes(100));
    await putFrame(b, pngBytes(100));
    await call(`/shows/${a.id}`, { method: 'DELETE', headers: auth(a.secret) });
    expect((await call(`/shows/${b.id}/frames/1`)).status).toBe(200);
  });
});

describe('retention: 24 hours after the last frame (alarm)', () => {
  const near = (actual: number | null, expected: number) => {
    expect(actual).not.toBeNull();
    expect(Math.abs(actual! - expected)).toBeLessThan(10_000);
  };

  it('a new show is set to expire in 24 hours', async () => {
    const show = await createShow();
    const alarm = await runInDurableObject(stubOf(show), (_o, state) => state.storage.getAlarm());
    near(alarm, Date.now() + SHOW_TTL_MS);
    near(alarm, show.expiresAt);
  });

  it('a new frame moves the expiry to 24 hours after it', async () => {
    const show = await createShow();
    // Pretend the show is old: its alarm is due in a second, as if a day had almost passed.
    await runInDurableObject(stubOf(show), async (_o, state) => {
      await state.storage.setAlarm(Date.now() + 1000);
      state.storage.sql.exec('UPDATE show SET expires_at = ?', Date.now() + 1000);
    });
    const f = (await (await putFrame(show, pngBytes(100))).json()) as { n: number; t: number };
    const after = await runInDurableObject(stubOf(show), async (_o, state) => ({
      alarm: await state.storage.getAlarm(),
      expires: state.storage.sql.exec<{ expires_at: number }>('SELECT expires_at FROM show').one().expires_at,
    }));
    near(after.alarm, f.t + SHOW_TTL_MS);
    near(after.expires, f.t + SHOW_TTL_MS);
  });

  it('when the alarm fires, the show is deleted and viewers are told', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(3 * CHUNK_BYTES, 5));
    const v = await connectViewer(show);
    expect(await runDurableObjectAlarm(stubOf(show))).toBe(true);
    expect(await v.waitFor(1)).toEqual([{ type: 'ended' }]);
    expect((await call(`/shows/${show.id}`)).status).toBe(404);
    expect((await call(`/shows/${show.id}/frames/1`)).status).toBe(404);
    expect((await putFrame(show, pngBytes(100))).status).toBe(404);
    const alarm = await runInDurableObject(stubOf(show), (_o, state) => state.storage.getAlarm());
    expect(alarm).toBeNull();
  });

  it('a deleted show has no alarm left to run', async () => {
    const show = await createShow();
    await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(show.secret) });
    expect(await runDurableObjectAlarm(stubOf(show))).toBe(false);
  });
});

describe('CORS', () => {
  const PWA = 'https://andreylebedenko.github.io';

  it('preflight of PUT with Authorization from the PWA: allowed', async () => {
    const show = await createShow();
    const res = await call(`/shows/${show.id}/frames`, {
      method: 'OPTIONS',
      headers: { Origin: PWA, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('PUT');
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('DELETE');
    expect(res.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('authorization');
    expect(res.headers.get('Vary')).toContain('Origin');
  });

  it('frame, list and other answers carry Vary: Origin, with an Origin, without it and from a foreign one', async () => {
    const show = await createShow();
    await putFrame(show, pngBytes(500));
    const paths = [`/shows/${show.id}/frames/1`, `/shows/${show.id}`, `/shows/${show.id}/frames/9`, '/shows/short', '/shows'];
    for (const path of paths) {
      for (const origin of [PWA, undefined, 'https://evil.example']) {
        const res = await call(path, origin ? { headers: { Origin: origin } } : {});
        expect(res.headers.get('Vary'), `${path} ${origin}`).toMatch(/(^|,\s*)Origin(\s*,|$)/);
      }
    }
    // The frame keeps its long cache, and only the allowed origin gets the allow header.
    const withOrigin = await call(`/shows/${show.id}/frames/1`, { headers: { Origin: PWA } });
    expect(withOrigin.headers.get('Cache-Control')).toContain('immutable');
    expect(withOrigin.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
    expect((await call(`/shows/${show.id}/frames/1`)).headers.get('Access-Control-Allow-Origin')).toBeNull();
    // Vary is not written twice where the CORS headers already have it.
    expect(withOrigin.headers.get('Vary')).toBe('Origin');
  });

  it('preflight from localhost (development): allowed', async () => {
    const res = await call('/shows', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST' } });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
  });

  it('preflight from any other origin: refused, no allow headers', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:9999', 'https://andreylebedenko.github.io.evil.example']) {
      const res = await call('/shows', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
      expect(res.status).toBe(403);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
    const none = await call('/shows', { method: 'OPTIONS' });
    expect(none.status).toBe(403);
  });

  it('real responses carry the header for an allowed origin only, errors too', async () => {
    const show = await createShow();
    const ok = await call(`/shows/${show.id}`, { headers: { Origin: PWA } });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
    const denied = await call('/shows', { method: 'POST', headers: { Origin: PWA } });
    expect(denied.status).toBe(401);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBe(PWA);
    const frame = await putFrame(show, pngBytes(50));
    expect(frame.headers.get('Access-Control-Allow-Origin')).toBeNull(); // no Origin sent
    const evil = await call(`/shows/${show.id}`, { headers: { Origin: 'https://evil.example' } });
    expect(evil.status).toBe(200);
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('routing and logging', () => {
  it('unknown paths: 404; a known path with the wrong method: 405', async () => {
    const show = await createShow();
    expect((await call('/')).status).toBe(404);
    expect((await call('/other')).status).toBe(404);
    expect((await call('/shows/short')).status).toBe(404);
    expect((await call(`/shows/${show.id}/unknown`)).status).toBe(404);
    expect((await call('/shows')).status).toBe(405);
    expect((await call(`/shows/${show.id}/frames`, { method: 'POST', headers: auth(show.secret), body: pngBytes(50) })).status).toBe(405);
    expect((await call(`/shows/${show.id}`, { method: 'PUT' })).status).toBe(405);
  });

  it('nothing is logged: not the secret, not the owner key, not the frame', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    try {
      const show = await createShow();
      await putFrame(show, pngBytes(1000));
      await putFrame(show, pngBytes(1000), 'wrong-secret');
      await call('/shows', { method: 'POST', headers: auth('wrong-owner-key') });
      await call(`/shows/${show.id}`, { method: 'DELETE', headers: auth(show.secret) });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('invariant of the part keys (config.ts, checked when the module loads)', () => {
  const ok = { frameMaxBytes: FRAME_MAX_BYTES, chunkBytes: CHUNK_BYTES, chunkKeySpan: CHUNK_KEY_SPAN, framesMax: FRAMES_MAX };

  it('the real limits satisfy it: the biggest frame has fewer parts than the key span, the frame count fits', () => {
    expect(() => checkChunkKeys(ok)).not.toThrow();
    expect(Math.ceil(FRAME_MAX_BYTES / CHUNK_BYTES)).toBeLessThan(CHUNK_KEY_SPAN);
    expect(FRAMES_MAX).toBeLessThanOrEqual(FRAME_NUMBER_MAX);
  });

  it('a frame with as many parts as the span is refused (its last part would be the first part of the next frame)', () => {
    expect(() => checkChunkKeys({ ...ok, frameMaxBytes: CHUNK_BYTES * CHUNK_KEY_SPAN })).toThrow(/parts/);
    expect(() => checkChunkKeys({ ...ok, frameMaxBytes: CHUNK_BYTES * (CHUNK_KEY_SPAN - 1) })).not.toThrow();
    expect(() => checkChunkKeys({ ...ok, chunkKeySpan: 5 })).toThrow(/parts/); // 10 MiB in 2 MiB parts = 5 parts, span 5
    expect(() => checkChunkKeys({ ...ok, chunkBytes: 1024 })).toThrow(/parts/);
  });

  it('more frames than the route can number, keys beyond exact integers, or non-positive numbers are refused', () => {
    expect(() => checkChunkKeys({ ...ok, framesMax: FRAME_NUMBER_MAX + 1 })).toThrow(/FRAMES_MAX/);
    expect(() => checkChunkKeys({ ...ok, framesMax: FRAME_NUMBER_MAX, chunkKeySpan: 2 ** 40 })).toThrow();
    expect(() => checkChunkKeys({ ...ok, framesMax: 0 })).toThrow(/positive integer/);
    expect(() => checkChunkKeys({ ...ok, chunkBytes: 1.5 })).toThrow(/positive integer/);
  });
});
