import { env, exports } from 'cloudflare:workers';

export const OWNER = 'test-owner-key';
export const BASE = 'https://relay.test';
export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The Worker under test (same isolate as the tests). */
export function call(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(BASE + path, init));
}

export function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** PNG signature followed by pseudo-random bytes (never repeating): a swapped or lost part changes the bytes. */
export function pngBytes(size: number, seed = 1): Uint8Array {
  const out = new Uint8Array(size);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  out.set(PNG_SIGNATURE.slice(0, Math.min(8, size)));
  return out;
}

export interface Show {
  id: string;
  secret: string;
  expiresAt: number;
}

export async function createShow(): Promise<Show> {
  const res = await call('/shows', { method: 'POST', headers: auth(OWNER) });
  if (res.status !== 201) throw new Error(`create failed: ${res.status}`);
  return (await res.json()) as Show;
}

export function putFrame(show: Show, body: BodyInit, secret = show.secret): Promise<Response> {
  return call(`/shows/${show.id}/frames`, { method: 'PUT', headers: { ...auth(secret), 'Content-Type': 'image/png' }, body });
}

export function stubOf(show: Show) {
  return env.SHOWS.get(env.SHOWS.idFromName(show.id));
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface Viewer {
  ws: WebSocket;
  messages: unknown[];
  closed: Promise<{ code: number; reason: string }>;
  /** Waits until `count` messages arrived in total. */
  waitFor(count: number): Promise<unknown[]>;
}

/** Connects a viewer to the live channel of a show (WebSocket through the Worker). */
export async function connectViewer(show: Show): Promise<Viewer> {
  const res = await call(`/shows/${show.id}/live`, { headers: { Upgrade: 'websocket' } });
  if (res.status !== 101 || !res.webSocket) throw new Error(`live failed: ${res.status}`);
  const ws = res.webSocket;
  ws.accept();
  const messages: unknown[] = [];
  const waiters: { count: number; resolve: (m: unknown[]) => void }[] = [];
  ws.addEventListener('message', (e) => {
    messages.push(JSON.parse(String(e.data)));
    for (const w of waiters.filter((x) => messages.length >= x.count)) w.resolve(messages);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener('close', (e) => {
      resolve({ code: e.code, reason: e.reason });
      ws.close();
    });
  });
  return {
    ws,
    messages,
    closed,
    waitFor(count) {
      if (messages.length >= count) return Promise.resolve(messages);
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}
