// Worker of the push-presentation relay (step 9.2, Р-9.1): routing, owner key, CORS.
// Everything about a show lives in the Durable Object `Show` (one object per show id).
// Nothing is logged: frames, secrets and the owner key never reach any log.

import type { Show } from './show';
import {
  allowedOrigins,
  bearer,
  corsHeaders,
  errorResponse,
  json,
  parseRoute,
  randomToken,
  secretsEqual,
} from './util';

export { Show } from './show';

declare global {
  namespace Cloudflare {
    interface Env {
      SHOWS: DurableObjectNamespace<Show>;
      /** Owner key: secret (wrangler secret put OWNER_KEY). Without it nobody can create a show. */
      OWNER_KEY?: string;
      /** Comma-separated origins allowed by CORS. */
      ALLOWED_ORIGINS?: string;
    }
  }
}

export default {
  async fetch(request: Request, env: Cloudflare.Env): Promise<Response> {
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin, allowedOrigins(env.ALLOWED_ORIGINS));

    if (request.method === 'OPTIONS') {
      // Preflight: answered only for an allowed origin.
      if (Object.keys(cors).length === 0) return errorResponse(403, 'origin_not_allowed');
      return new Response(null, { status: 204, headers: cors });
    }

    const response = await route(request, env);
    if (response.status === 101) return response; // WebSocket: CORS does not apply
    const out = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    // The answer depends on the Origin of the request (CORS headers only for an allowed one): every answer says so, also one to a
    // request without Origin, so a cache never gives an answer stored without CORS headers to a request that has an Origin
    // (an <img> loaded without CORS and a fetch of the same frame share the immutable cache entry otherwise).
    if (!/(^|,\s*)Origin\s*(,|$)/i.test(out.headers.get('Vary') ?? '')) out.headers.append('Vary', 'Origin');
    return out;
  },
} satisfies ExportedHandler<Cloudflare.Env>;

async function route(request: Request, env: Cloudflare.Env): Promise<Response> {
  const r = parseRoute(new URL(request.url).pathname, request.method);
  if (r === null) return errorResponse(404, 'not_found');
  if (r === 'method') return errorResponse(405, 'method_not_allowed');

  if (r.kind === 'create') {
    const key = bearer(request);
    const owner = env.OWNER_KEY;
    // No key configured means nobody is the owner: closed, never open.
    if (key === null || !owner || !(await secretsEqual(key, owner))) return errorResponse(401, 'unauthorized');
    const id = randomToken();
    const secret = randomToken();
    const { expiresAt } = await env.SHOWS.get(env.SHOWS.idFromName(id)).create(secret);
    return json({ id, secret, expiresAt }, 201);
  }

  return env.SHOWS.get(env.SHOWS.idFromName(r.id)).fetch(request);
}
