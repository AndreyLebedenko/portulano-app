// Client of the push-presentation relay (step 9.2, Р-9.1, К-19): the Cloudflare Worker in relay/.
// Create a show, send a frame (PNG), read the list, the address of a frame, follow the live
// channel (WebSocket with reconnection and a fallback poll of the list), end the show.
//
// Failures come typed (RelayError.kind), so the caller can word a toast and decide whether to repeat:
//   offline          no network / the relay is unreachable (retry later)
//   unauthorized     the owner key is wrong (POST /shows → 401)
//   forbidden        the secret of the show is wrong (403)
//   ended            the show is over or never existed (404/410)
//   too_large        the frame is over the relay's limit (413)
//   too_many_frames  the show has the most frames the relay keeps (409)
//   not_configured   no relay address was set in the build
//   other            anything else (bad answer, 5xx, 415…)
// The owner key is a parameter: where the app takes it from is the business of step 9.3.

export type RelayErrorKind =
  | 'offline'
  | 'unauthorized'
  | 'forbidden'
  | 'ended'
  | 'too_large'
  | 'too_many_frames'
  | 'not_configured'
  | 'other';

export class RelayError extends Error {
  constructor(
    readonly kind: RelayErrorKind,
    readonly status?: number,
    message?: string,
  ) {
    super(message ?? (status === undefined ? kind : `${kind} (${status})`));
    this.name = 'RelayError';
  }

  /** Worth repeating the same call later with no change (network gone, relay hiccup). */
  get retryable(): boolean {
    return this.kind === 'offline' || (this.kind === 'other' && (this.status ?? 0) >= 500);
  }
}

export interface ShowInfo {
  id: string;
  /** Secret of the show: whoever has it can send frames and end the show. */
  secret: string;
  /** When the relay deletes the show if no frame comes (ms since epoch). */
  expiresAt: number;
}

export interface FrameInfo {
  n: number;
  t: number;
  size: number;
}

export interface FrameList {
  frames: FrameInfo[];
  ended: boolean;
}

export type LiveState = 'connecting' | 'live' | 'polling';

export interface LiveHandlers {
  /** A frame the subscriber has not seen yet (in order of numbers, each once). */
  onFrame(frame: { n: number; t: number }): void;
  /** The show is over (ended by the author, expired, or gone). No more events follow. */
  onEnded(): void;
  /** How the subscription is fed now: the WebSocket, or the fallback poll while it is down. */
  onState?(state: LiveState): void;
}

export interface LiveOptions {
  /** Highest frame number the subscriber already has; frames after it are reported. Default 0: all frames. */
  since?: number;
  /** Fallback poll interval while the WebSocket is down, ms. */
  pollMs?: number;
  /** Waits before the 1st, 2nd… reconnection, ms (the last value repeats). */
  backoffMs?: number[];
  /** Keep-alive "ping" interval on an open WebSocket, ms (0: none). */
  heartbeatMs?: number;
}

/** The part of WebSocket the client uses (the real one and a test double both fit). */
export interface SocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export type SocketCtor = new (url: string) => SocketLike;

export interface RelayClientOptions {
  /** Address of the relay without a trailing slash; empty: not configured. Default: from the build (relayBaseUrl). */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Default: the global WebSocket if there is one (without it the client only polls). */
  WebSocket?: SocketCtor | null;
}

export interface RelayClient {
  createShow(ownerKey: string): Promise<ShowInfo>;
  sendFrame(id: string, secret: string, png: Blob | Uint8Array | ArrayBuffer): Promise<{ n: number; t: number }>;
  listFrames(id: string): Promise<FrameList>;
  /** Address of a frame image (for <img>, opening and downloading). Throws RelayError('not_configured') when the build has no relay address (never a relative path). */
  frameUrl(id: string, n: number): string;
  /** Ends the show and deletes its frames. A show that is already gone counts as ended (no error). */
  endShow(id: string, secret: string): Promise<void>;
  /** Follows a show; returns the function that stops it. */
  subscribe(id: string, handlers: LiveHandlers, options?: LiveOptions): () => void;
}

/** Address of the relay from the build environment: VITE_RELAY_URL, in dev a local `wrangler dev`, otherwise none. */
export function relayBaseUrl(env: { VITE_RELAY_URL?: string; DEV?: boolean } = import.meta.env): string {
  const set = env.VITE_RELAY_URL?.trim();
  if (set) return set.replace(/\/+$/, '');
  return env.DEV ? 'http://localhost:8787' : '';
}

/** How long the relay keeps a show after its last frame (relay/src/config.ts SHOW_TTL_MS): the app counts the expiry of a show with it. */
export const SHOW_TTL_MS = 24 * 60 * 60 * 1000;

const DEFAULT_POLL_MS = 5000;
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const DEFAULT_HEARTBEAT_MS = 25000;

export function createRelayClient(options: RelayClientOptions = {}): RelayClient {
  const base = (options.baseUrl ?? relayBaseUrl()).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const Socket: SocketCtor | null =
    options.WebSocket !== undefined ? options.WebSocket : typeof WebSocket !== 'undefined' ? (WebSocket as unknown as SocketCtor) : null;

  const enc = encodeURIComponent;

  async function request(path: string, init: RequestInit): Promise<Response> {
    if (!base) throw new RelayError('not_configured');
    let res: Response;
    try {
      res = await doFetch(base + path, init);
    } catch {
      throw new RelayError('offline');
    }
    if (res.ok) return res;
    throw await errorOf(res);
  }

  async function errorOf(res: Response): Promise<RelayError> {
    const s = res.status;
    if (s === 401) return new RelayError('unauthorized', s);
    if (s === 403) return new RelayError('forbidden', s);
    if (s === 404 || s === 410) return new RelayError('ended', s);
    if (s === 413) return new RelayError('too_large', s);
    if (s === 409) {
      const body = await readJson(res);
      if (isRecord(body) && body.error === 'too_many_frames') return new RelayError('too_many_frames', s);
    }
    return new RelayError('other', s);
  }

  async function jsonOf(res: Response): Promise<unknown> {
    try {
      return await res.json();
    } catch {
      throw new RelayError('other', res.status, 'bad answer of the relay');
    }
  }

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const client: RelayClient = {
    async createShow(ownerKey) {
      const res = await request('/shows', { method: 'POST', headers: bearer(ownerKey) });
      const b = await jsonOf(res);
      if (!isRecord(b) || typeof b.id !== 'string' || typeof b.secret !== 'string' || typeof b.expiresAt !== 'number') {
        throw new RelayError('other', res.status, 'bad answer of the relay');
      }
      return { id: b.id, secret: b.secret, expiresAt: b.expiresAt };
    },

    async sendFrame(id, secret, png) {
      const res = await request(`/shows/${enc(id)}/frames`, {
        method: 'PUT',
        headers: { ...bearer(secret), 'Content-Type': 'image/png' },
        body: png as BodyInit,
      });
      const b = await jsonOf(res);
      if (!isRecord(b) || typeof b.n !== 'number' || typeof b.t !== 'number') {
        throw new RelayError('other', res.status, 'bad answer of the relay');
      }
      return { n: b.n, t: b.t };
    },

    async listFrames(id) {
      const res = await request(`/shows/${enc(id)}`, { method: 'GET' });
      const b = await jsonOf(res);
      if (!isRecord(b) || !Array.isArray(b.frames)) throw new RelayError('other', res.status, 'bad answer of the relay');
      const frames: FrameInfo[] = [];
      for (const f of b.frames) {
        if (!isRecord(f) || typeof f.n !== 'number' || typeof f.t !== 'number' || typeof f.size !== 'number') {
          throw new RelayError('other', res.status, 'bad answer of the relay');
        }
        frames.push({ n: f.n, t: f.t, size: f.size });
      }
      return { frames, ended: b.ended === true };
    },

    frameUrl(id, n) {
      if (!base) throw new RelayError('not_configured');
      return `${base}/shows/${enc(id)}/frames/${n}`;
    },

    async endShow(id, secret) {
      try {
        await request(`/shows/${enc(id)}`, { method: 'DELETE', headers: bearer(secret) });
      } catch (e) {
        if (e instanceof RelayError && e.kind === 'ended') return;
        throw e;
      }
    },

    subscribe(id, handlers, opts = {}) {
      return subscribeLive(id, handlers, opts);
    },
  };

  function liveUrl(id: string): string {
    return `${base.replace(/^http/, 'ws')}/shows/${enc(id)}/live`;
  }

  function subscribeLive(id: string, handlers: LiveHandlers, opts: LiveOptions): () => void {
    const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
    const backoff = opts.backoffMs && opts.backoffMs.length > 0 ? opts.backoffMs : DEFAULT_BACKOFF_MS;
    const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

    let lastN = opts.since ?? 0;
    let stopped = false;
    let socket: SocketLike | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    let syncing = false;
    let state: LiveState | null = null;

    const setState = (s: LiveState) => {
      if (state === s || stopped) return;
      state = s;
      handlers.onState?.(s);
    };

    const stop = () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      reconnectTimer = pollTimer = heartbeatTimer = null;
      const s = socket;
      socket = null;
      if (s) {
        s.onopen = s.onmessage = s.onclose = s.onerror = null;
        try {
          s.close();
        } catch {
          // Already closed.
        }
      }
    };

    const finish = () => {
      if (stopped) return;
      stop();
      handlers.onEnded();
    };

    const report = (n: number, t: number) => {
      if (n <= lastN) return;
      lastN = n;
      handlers.onFrame({ n, t });
    };

    /** Asks for the list and reports the frames that were missed (after a gap, a reconnection, or in the fallback poll). */
    const resync = async () => {
      if (syncing || stopped) return;
      syncing = true;
      try {
        const list = await client.listFrames(id);
        if (stopped) return;
        for (const f of list.frames) report(f.n, f.t);
        if (list.ended) finish();
      } catch (e) {
        if (e instanceof RelayError && e.kind === 'ended') finish();
        // Any other failure: the next poll or reconnection tries again.
      } finally {
        syncing = false;
      }
    };

    const startPolling = () => {
      setState('polling');
      if (pollTimer) return;
      void resync();
      pollTimer = setInterval(() => void resync(), pollMs);
    };

    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    };

    const connect = () => {
      reconnectTimer = null;
      if (stopped) return;
      if (!Socket) {
        startPolling();
        return;
      }
      setState(pollTimer ? 'polling' : 'connecting');
      let ws: SocketLike;
      try {
        ws = new Socket(liveUrl(id));
      } catch {
        lost();
        return;
      }
      socket = ws;
      let dead = false;

      ws.onopen = () => {
        if (stopped || socket !== ws) return;
        attempt = 0;
        stopPolling();
        setState('live');
        void resync(); // what came between the list the subscriber has and this connection
        if (heartbeatMs > 0) {
          heartbeatTimer = setInterval(() => {
            try {
              ws.send('ping');
            } catch {
              // A broken connection reports itself with a close event.
            }
          }, heartbeatMs);
        }
      };

      ws.onmessage = (ev) => {
        if (stopped || socket !== ws) return;
        const msg = parseMessage(ev.data);
        if (!msg) return; // "pong" and anything unknown
        if (msg.type === 'ended') {
          finish();
        } else if (msg.n === lastN + 1) {
          report(msg.n, msg.t);
        } else if (msg.n > lastN) {
          void resync(); // a gap: fetch the list, it has the missing frames too
        }
      };

      const down = () => {
        if (dead || stopped || socket !== ws) return;
        dead = true;
        socket = null;
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        lost();
      };
      ws.onclose = down;
      ws.onerror = down;
    };

    /** The WebSocket is not there: poll the list meanwhile and try to connect again, later each time. */
    const lost = () => {
      startPolling();
      const wait = backoff[Math.min(attempt, backoff.length - 1)]!;
      attempt++;
      reconnectTimer = setTimeout(connect, wait);
    };

    connect();
    return stop;
  }

  return client;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

type LiveMessage = { type: 'frame'; n: number; t: number } | { type: 'ended' };

function parseMessage(data: unknown): LiveMessage | null {
  if (typeof data !== 'string') return null;
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  if (v.type === 'ended') return { type: 'ended' };
  if (v.type === 'frame' && typeof v.n === 'number' && typeof v.t === 'number') return { type: 'frame', n: v.n, t: v.t };
  return null;
}
