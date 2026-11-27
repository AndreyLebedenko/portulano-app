// Small pure helpers of the relay: ids, secrets, routes, CORS, PNG signature.

import { TOKEN_BYTES } from './config';

export type Route =
  | { kind: 'create' }
  | { kind: 'list'; id: string }
  | { kind: 'put'; id: string }
  | { kind: 'frame'; id: string; n: number }
  | { kind: 'live'; id: string }
  | { kind: 'end'; id: string };

const ID_RE = /^[A-Za-z0-9_-]{22}$/; // 16 bytes in base64url without padding
const N_RE = /^[1-9][0-9]{0,5}$/;

/** Parses the path; the method decides between routes that share a path. `null`: the path is not ours. */
export function parseRoute(pathname: string, method: string): Route | 'method' | null {
  const parts = pathname.split('/').filter((p, i) => i > 0 || p !== '');
  if (parts[0] !== 'shows') return null;
  if (parts.length === 1) return method === 'POST' ? { kind: 'create' } : 'method';
  const id = parts[1]!;
  if (!ID_RE.test(id)) return null;
  if (parts.length === 2) {
    if (method === 'GET') return { kind: 'list', id };
    if (method === 'DELETE') return { kind: 'end', id };
    return 'method';
  }
  if (parts.length === 3 && parts[2] === 'frames') return method === 'PUT' ? { kind: 'put', id } : 'method';
  if (parts.length === 3 && parts[2] === 'live') return method === 'GET' ? { kind: 'live', id } : 'method';
  if (parts.length === 4 && parts[2] === 'frames' && N_RE.test(parts[3]!)) {
    return method === 'GET' ? { kind: 'frame', id, n: Number(parts[3]) } : 'method';
  }
  return null;
}

export function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 128 bits from the cryptographic generator, base64url (22 characters). */
export function randomToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two secrets: both are hashed first, so the compared buffers have equal length. */
export async function secretsEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256(a), sha256(b)]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

/** `Authorization: Bearer <token>` → token, or null. */
export function bearer(request: Request): string | null {
  const h = request.headers.get('Authorization');
  if (!h) return null;
  const m = /^Bearer (\S+)$/.exec(h);
  return m ? m[1]! : null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function hasPngSignature(bytes: Uint8Array): boolean {
  return bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers: h });
}

export function errorResponse(status: number, code: string): Response {
  return json({ error: code }, status);
}

/** Reads the body, but gives up (returns null) as soon as it grows over `max` bytes — a huge upload is never buffered. */
export async function readBodyLimited(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = request.headers.get('Content-Length');
  if (declared !== null && Number(declared) > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export function allowedOrigins(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** CORS headers for a request whose Origin is in the allowed list; empty for any other origin. */
export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
