// One Durable Object per show (Р-9.1): the frames of the show, its secret, its viewers, its expiry.
//
// Storage (SQLite of the Durable Object):
//   show(id = 1, secret_hash, created_at, expires_at)   — exists only while the show lives;
//   frames(n, t, size)                                  — n is the rowid: 1, 2, 3…;
//   chunks(k, data)                                     — frame parts, k = n × CHUNK_KEY_SPAN + part index.
// Both frames and chunks are keyed by the rowid, so a row costs one "row written", not two (no extra index).
// The end of a show (DELETE or the alarm) removes everything with deleteAlarm() + deleteAll(): the object
// holds nothing afterwards and answers 404 to everything.

import { DurableObject } from 'cloudflare:workers';
import { CHUNK_BYTES, CHUNK_KEY_SPAN, FRAMES_MAX, FRAME_MAX_BYTES, SHOW_TTL_MS } from './config';
import {
  bearer,
  errorResponse,
  hasPngSignature,
  json,
  parseRoute,
  readBodyLimited,
  secretsEqual,
  sha256,
  toHex,
} from './util';

interface ShowRow extends Record<string, SqlStorageValue> {
  secret_hash: string;
  expires_at: number;
}

interface FrameRow extends Record<string, SqlStorageValue> {
  n: number;
  t: number;
  size: number;
}

class FramesLimit extends Error {}

export class Show extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // A viewer's keep-alive "ping" is answered without waking the object (no billed request, no duration).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** RPC from the Worker (not reachable from outside): starts the show. The secret is kept hashed. */
  async create(secret: string): Promise<{ expiresAt: number }> {
    if (this.row()) throw new Error('show exists');
    const now = Date.now();
    const expiresAt = now + SHOW_TTL_MS;
    const secretHash = toHex(await sha256(secret));
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec('CREATE TABLE IF NOT EXISTS show (id INTEGER PRIMARY KEY CHECK (id = 1), secret_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS frames (n INTEGER PRIMARY KEY, t INTEGER NOT NULL, size INTEGER NOT NULL)');
      sql.exec('CREATE TABLE IF NOT EXISTS chunks (k INTEGER PRIMARY KEY, data BLOB NOT NULL)');
      sql.exec('INSERT INTO show (id, secret_hash, created_at, expires_at) VALUES (1, ?, ?, ?)', secretHash, now, expiresAt);
    });
    await this.ctx.storage.setAlarm(expiresAt);
    return { expiresAt };
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = parseRoute(url.pathname, request.method);
    if (route === null || route === 'method' || route.kind === 'create') return errorResponse(404, 'not_found');
    const show = this.row();
    if (!show) return errorResponse(404, 'not_found');
    switch (route.kind) {
      case 'list':
        return json({ frames: this.frames(), ended: false });
      case 'frame':
        return this.getFrame(route.n);
      case 'live':
        return this.live(request);
      case 'put':
        if (!(await this.authorized(request, show))) return errorResponse(403, 'forbidden');
        return this.putFrame(request);
      case 'end':
        if (!(await this.authorized(request, show))) return errorResponse(403, 'forbidden');
        await this.endShow();
        return new Response(null, { status: 204 });
    }
  }

  /** The alarm is the expiry: 24 hours after the last frame (every new frame moves it). */
  override async alarm(): Promise<void> {
    await this.endShow();
  }

  override async webSocketMessage(): Promise<void> {
    // Viewers only listen; whatever they send is ignored.
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // Complete the closing handshake (codes that cannot be sent are replaced by a plain close).
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code);
    else ws.close();
  }

  // --- storage ---

  private row(): ShowRow | null {
    const sql = this.ctx.storage.sql;
    const has = sql.exec("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'show'").toArray();
    if (has.length === 0) return null;
    const rows = sql.exec<ShowRow>('SELECT secret_hash, expires_at FROM show WHERE id = 1').toArray();
    return rows[0] ?? null;
  }

  private frames(): { n: number; t: number; size: number }[] {
    return this.ctx.storage.sql
      .exec<FrameRow>('SELECT n, t, size FROM frames ORDER BY n')
      .toArray()
      .map((r) => ({ n: r.n, t: r.t, size: r.size }));
  }

  private async authorized(request: Request, show: ShowRow): Promise<boolean> {
    const given = bearer(request);
    if (given === null) return false;
    return secretsEqual(toHex(await sha256(given)), show.secret_hash);
  }

  // --- frames ---

  private async putFrame(request: Request): Promise<Response> {
    if (this.frameCount() >= FRAMES_MAX) return errorResponse(409, 'too_many_frames');
    const body = await readBodyLimited(request, FRAME_MAX_BYTES);
    if (body === null) return errorResponse(413, 'too_large');
    if (!hasPngSignature(body)) return errorResponse(415, 'not_png');

    const sql = this.ctx.storage.sql;
    const t = Date.now();
    let n = 0;
    try {
      // No await between choosing the number and writing: concurrent uploads get different numbers.
      this.ctx.storage.transactionSync(() => {
        if (this.frameCount() >= FRAMES_MAX) throw new FramesLimit();
        n = sql.exec<{ n: number }>('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM frames').one().n;
        sql.exec('INSERT INTO frames (n, t, size) VALUES (?, ?, ?)', n, t, body.byteLength);
        for (let i = 0, at = 0; at < body.byteLength; i++, at += CHUNK_BYTES) {
          // slice() copies the part: SQLite gets its own bytes, not a view of the whole body.
          sql.exec('INSERT INTO chunks (k, data) VALUES (?, ?)', n * CHUNK_KEY_SPAN + i, body.slice(at, at + CHUNK_BYTES));
        }
        sql.exec('UPDATE show SET expires_at = ? WHERE id = 1', t + SHOW_TTL_MS);
      });
    } catch (e) {
      if (e instanceof FramesLimit) return errorResponse(409, 'too_many_frames');
      throw e;
    }
    await this.ctx.storage.setAlarm(t + SHOW_TTL_MS);
    this.broadcast({ type: 'frame', n, t });
    return json({ n, t });
  }

  private frameCount(): number {
    return this.ctx.storage.sql.exec<{ c: number }>('SELECT COUNT(*) AS c FROM frames').one().c;
  }

  private getFrame(n: number): Response {
    const sql = this.ctx.storage.sql;
    const frame = sql.exec<FrameRow>('SELECT n, t, size FROM frames WHERE n = ?', n).toArray()[0];
    if (!frame) return errorResponse(404, 'not_found');
    const out = new Uint8Array(frame.size);
    let at = 0;
    const parts = sql.exec<{ data: ArrayBuffer }>('SELECT data FROM chunks WHERE k >= ? AND k < ? ORDER BY k', n * CHUNK_KEY_SPAN, (n + 1) * CHUNK_KEY_SPAN);
    for (const part of parts) {
      const bytes = new Uint8Array(part.data);
      if (at + bytes.byteLength > out.byteLength) return errorResponse(500, 'corrupt');
      out.set(bytes, at);
      at += bytes.byteLength;
    }
    if (at !== out.byteLength) return errorResponse(500, 'corrupt');
    return new Response(out, {
      headers: {
        'Content-Type': 'image/png',
        // A frame never changes under its number: the browser may keep it as long as it likes.
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // --- viewers ---

  private live(request: Request): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return errorResponse(426, 'upgrade_required');
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    // acceptWebSocket (not accept): the object may hibernate while the viewers stay connected.
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(message: { type: 'frame'; n: number; t: number } | { type: 'ended' }): void {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        // A dead connection must not stop the others from being told.
      }
    }
  }

  private async endShow(): Promise<void> {
    this.broadcast({ type: 'ended' });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'ended');
      } catch {
        // Already closed.
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
