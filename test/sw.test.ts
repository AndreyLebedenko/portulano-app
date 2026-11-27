// The real src/sw/sw.js run against a fake ServiceWorkerGlobalScope, and the page-side
// update policy (src/app/swClient.ts): a new version waits for the next launch.

import { describe, expect, it, vi } from 'vitest';
import { readSwTemplate, swSource } from '../build/pwaBuild.mjs';
import {
  RELOADED_KEY,
  activateWaitingOnLaunch,
  registerShell,
  requestPersistence,
  shellDiagLines,
  type ContainerLike,
  type RegistrationLike,
  type WorkerLike,
} from '../src/app/swClient';

const SCOPE = 'https://example.github.io/portulano-site/';
const PRECACHE = ['assets/index-abc.js', 'assets/index-def.css', 'icon-192.png', 'index.html', 'manifest.webmanifest'];
/** index.html of a build: refers (relative, as Vite writes it) to the files of the same build. */
const indexHtml = (js: string) =>
  `<!doctype html><link rel="manifest" href="manifest.webmanifest" /><link rel="icon" href="icon-192.png" />` +
  `<script type="module" crossorigin src="./${js}"></script><link rel="stylesheet" crossorigin href="./assets/index-def.css">` +
  `<a href="https://other.example/page">external links are not shell files</a>`;
const GOOD_INDEX = indexHtml('assets/index-abc.js');

type Listener = (e: unknown) => void;

class FakeCaches {
  readonly stores = new Map<string, Map<string, Response>>();
  /** `site`: bodies the "server" returns for addAll, by path in the scope; default "body of <url>". */
  constructor(readonly site: Record<string, string> = { 'index.html': GOOD_INDEX }) {}
  /** Puts a shell of an older version straight into the cache. */
  seed(name: string, files: Record<string, string>) {
    const store = new Map<string, Response>();
    for (const [p, body] of Object.entries(files)) store.set(SCOPE + p, new Response(body));
    this.stores.set(name, store);
  }
  async open(name: string) {
    let s = this.stores.get(name);
    if (!s) this.stores.set(name, (s = new Map()));
    const store = s;
    return {
      addAll: async (reqs: Request[]) => {
        // Like a dev/static server: responses vary by Origin.
        for (const r of reqs) {
          const body = this.site[r.url.slice(SCOPE.length)] ?? `body of ${r.url}`;
          store.set(r.url, new Response(body, { headers: { Vary: 'Origin' } }));
        }
      },
      put: async (req: Request | string, res: Response) => {
        store.set(typeof req === 'string' ? req : req.url, res);
      },
      match: async (req: Request | string, opts?: { ignoreSearch?: boolean; ignoreVary?: boolean }) => {
        let url = typeof req === 'string' ? req : req.url;
        if (opts?.ignoreSearch) url = url.split('?')[0]!;
        const hit = store.get(url);
        // Vary: Origin — a request with another Origin (a module script sends one) does not match.
        const origin = typeof req === 'string' ? null : req.headers.get('Origin');
        if (hit && !opts?.ignoreVary && hit.headers.get('Vary') === 'Origin' && origin !== null) return undefined;
        return hit?.clone();
      },
    };
  }
  async keys() {
    return [...this.stores.keys()];
  }
  /** Shell caches only (not the worker's meta cache). */
  shells() {
    return [...this.stores.keys()].filter((k) => k.startsWith('whiteboard-shell-')).sort();
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

function runSw(version: string, caches = new FakeCaches(), net: (r: Request) => Promise<Response> = () => Promise.reject(new TypeError('offline'))) {
  const listeners = new Map<string, Listener>();
  // navigate() of a real WindowClient settles only after the navigation, whose fetch waits
  // for the activation: a worker that awaits it inside activate deadlocks. Here it never settles.
  const windows = [{ url: SCOPE, navigate: vi.fn(() => new Promise<void>(() => undefined)) }];
  const self = {
    registration: { scope: SCOPE },
    location: { origin: new URL(SCOPE).origin },
    clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn(async () => windows) },
    skipWaiting: vi.fn(async () => undefined),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
  };
  // Relative URLs in sw.js resolve against the worker script, as in a browser.
  const RequestAt = class extends Request {
    constructor(input: string | Request, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, SCOPE + 'sw.js').href : input, init);
    }
  };
  const code = swSource(readSwTemplate(), version, PRECACHE);
  new Function('self', 'caches', 'fetch', 'Request', code)(self, caches, net, RequestAt);

  async function dispatch(type: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    const waits: Promise<unknown>[] = [];
    let response: Promise<unknown> | undefined;
    const e = { ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<unknown>) => (response = p) };
    listeners.get(type)!(e);
    await Promise.all(waits);
    return response;
  }
  return { self, caches, dispatch, windows };
}

describe('service worker (src/sw/sw.js)', () => {
  it('install precaches the whole list for this version and does NOT skip waiting', async () => {
    const sw = runSw('v2');
    await sw.dispatch('install');
    expect(sw.caches.shells()).toEqual(['whiteboard-shell-v2']);
    expect([...sw.caches.stores.get('whiteboard-shell-v2')!.keys()].sort()).toEqual(PRECACHE.map((p) => SCOPE + p).sort());
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
  });

  it('skips waiting only when the page asks (at the next launch)', async () => {
    const sw = runSw('v2');
    await sw.dispatch('message', { data: { type: 'other' } });
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    await sw.dispatch('message', { data: { type: 'SKIP_WAITING' } });
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
  });

  it('activate deletes the shell caches of older versions only, then claims clients', async () => {
    const caches = new FakeCaches();
    await caches.open('whiteboard-shell-v1');
    await caches.open('unrelated-cache');
    const sw = runSw('v2', caches);
    await sw.dispatch('install');
    await sw.dispatch('activate');
    expect([...caches.stores.keys()].filter((k) => k !== 'whiteboard-sw-meta').sort()).toEqual(['unrelated-cache', 'whiteboard-shell-v2']);
    expect(sw.self.clients.claim).toHaveBeenCalledOnce();
  });

  it('offline: navigation opens the cached index.html, assets come from the cache', async () => {
    const sw = runSw('v2');
    await sw.dispatch('install');
    const nav = new Request(SCOPE + 'some/deep/path?x=1');
    Object.defineProperty(nav, 'mode', { value: 'navigate' });
    const page = (await sw.dispatch('fetch', { request: nav })) as Response;
    expect(await page.text()).toBe(GOOD_INDEX);
    // A module script (crossorigin) carries an Origin header.
    const js = (await sw.dispatch('fetch', { request: new Request(SCOPE + 'assets/index-abc.js', { headers: { Origin: new URL(SCOPE).origin } }) })) as Response;
    expect(await js.text()).toBe(`body of ${SCOPE}assets/index-abc.js`);
  });

  it('the page of viewers (view.html, step 9.3) is never replaced by the shell: its navigation goes to the network, online or not', async () => {
    const sw = runSw('v2');
    await sw.dispatch('install');
    const nav = (path: string) => {
      const r = new Request(SCOPE + path);
      Object.defineProperty(r, 'mode', { value: 'navigate' });
      return r;
    };
    expect(await sw.dispatch('fetch', { request: nav('view.html') })).toBeUndefined();
    expect(await sw.dispatch('fetch', { request: nav('view.html?from=qr') })).toBeUndefined();
    // Any other navigation still opens the app shell (also a path that merely ends alike).
    for (const path of ['index.html', '', 'some/deep/path', 'sub/view.html', 'view.html.bak']) {
      const page = (await sw.dispatch('fetch', { request: nav(path) })) as Response;
      expect(await page.text(), path).toBe(GOOD_INDEX);
    }
  });

  it('does not intercept other origins, other paths or non-GET requests', async () => {
    const sw = runSw('v2');
    await sw.dispatch('install');
    expect(await sw.dispatch('fetch', { request: new Request('https://other.example/x.js') })).toBeUndefined();
    expect(await sw.dispatch('fetch', { request: new Request('https://example.github.io/other-site/x.js') })).toBeUndefined();
    expect(await sw.dispatch('fetch', { request: new Request(SCOPE + 'index.html', { method: 'POST' }) })).toBeUndefined();
  });

  it('install refuses a build whose index.html refers to a file it does not contain; the old version stays', async () => {
    const caches = new FakeCaches({ 'index.html': indexHtml('assets/index-OLD.js') });
    caches.seed('whiteboard-shell-v1', { 'index.html': GOOD_INDEX, 'assets/index-abc.js': 'js', 'assets/index-def.css': 'css', 'icon-192.png': 'png', 'manifest.webmanifest': '{}' });
    const sw = runSw('v2', caches);
    await expect(sw.dispatch('install')).rejects.toThrow(/inconsistent shell v2: index.html refers to missing .*assets\/index-OLD\.js/);
    expect(caches.shells()).toEqual(['whiteboard-shell-v1']); // the new cache is gone, the old one untouched
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
  });

  it('install refuses a build without index.html in its cache', async () => {
    const caches = new FakeCaches();
    const sw = runSw('v2', caches);
    // the fake server answers, but index.html is then dropped as if the cache lost it
    const open = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const c = await open(name);
      const addAll = c.addAll;
      c.addAll = async (reqs: Request[]) => {
        await addAll(reqs);
        caches.stores.get(name)!.delete(SCOPE + 'index.html');
      };
      return c;
    };
    await expect(sw.dispatch('install')).rejects.toThrow(/inconsistent shell/);
  });

  it('an older shell that cannot start (its index.html refers to a missing JS) is replaced at once and its windows reloaded', async () => {
    const caches = new FakeCaches();
    // e4a9163: index.html of the previous build + the new JS
    caches.seed('whiteboard-shell-v1', { 'index.html': indexHtml('assets/index-PREV.js'), 'assets/index-NEW.js': 'js', 'assets/index-def.css': 'css', 'icon-192.png': 'png', 'manifest.webmanifest': '{}' });
    const sw = runSw('v2', caches);
    await sw.dispatch('install');
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
    await sw.dispatch('activate');
    expect(caches.shells()).toEqual(['whiteboard-shell-v2']);
    expect(sw.windows[0]!.navigate).toHaveBeenCalledWith(SCOPE);
  });

  it('a leftover unusable cache that is not the active one (interrupted install) changes nothing', async () => {
    const caches = new FakeCaches();
    // v1 activated by this worker code: the active cache is recorded
    const first = runSw('v1');
    await first.dispatch('install');
    await first.dispatch('activate');
    caches.stores.clear();
    caches.seed('whiteboard-shell-v0-partial', {}); // empty leftover, listed first
    for (const [k, v] of first.caches.stores) caches.stores.set(k, v);
    const sw = runSw('v2', caches);
    await sw.dispatch('install');
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    await sw.dispatch('activate');
    expect(sw.windows[0]!.navigate).not.toHaveBeenCalled();
  });

  it('activation records the active cache; the next version checks exactly that one', async () => {
    const caches = new FakeCaches();
    const sw = runSw('v2', caches);
    await sw.dispatch('install');
    await sw.dispatch('activate');
    const meta = await (await caches.open('whiteboard-sw-meta')).match(SCOPE + '__active-shell-cache');
    expect(await meta!.text()).toBe('whiteboard-shell-v2');
  });

  it('a usable older shell is NOT replaced: the new version waits, no window is reloaded', async () => {
    const caches = new FakeCaches();
    caches.seed('whiteboard-shell-v1', { 'index.html': indexHtml('assets/index-v1.js'), 'assets/index-v1.js': 'js', 'assets/index-def.css': 'css', 'icon-192.png': 'png', 'manifest.webmanifest': '{}' });
    const sw = runSw('v2', caches);
    await sw.dispatch('install');
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    await sw.dispatch('activate'); // later, at the next launch
    expect(sw.windows[0]!.navigate).not.toHaveBeenCalled();
  });

  it('navigation: an unusable cached shell is not served while online; offline it is the last resort', async () => {
    let online = true;
    const caches = new FakeCaches();
    const sw = runSw('v2', caches, async () => (online ? new Response('index from network') : Promise.reject(new TypeError('offline'))));
    await sw.dispatch('install');
    caches.stores.get('whiteboard-shell-v2')!.delete(SCOPE + 'assets/index-abc.js');
    const nav = () => {
      const r = new Request(SCOPE);
      Object.defineProperty(r, 'mode', { value: 'navigate' });
      return r;
    };
    expect(await ((await sw.dispatch('fetch', { request: nav() })) as Response).text()).toBe('index from network');
    online = false;
    expect(await ((await sw.dispatch('fetch', { request: nav() })) as Response).text()).toBe(GOOD_INDEX);
  });

  it('a file not in the cache goes to the network', async () => {
    const sw = runSw('v2', new FakeCaches(), async () => new Response('from network'));
    await sw.dispatch('install');
    const r = (await sw.dispatch('fetch', { request: new Request(SCOPE + 'not-cached.txt') })) as Response;
    expect(await r.text()).toBe('from network');
  });
});

// ---------- page side ----------

class FakeWorker implements WorkerLike {
  state = 'installing';
  readonly messages: unknown[] = [];
  private fns: (() => void)[] = [];
  constructor(private readonly onMessage?: (m: unknown) => void) {}
  postMessage(m: unknown) {
    this.messages.push(m);
    this.onMessage?.(m);
  }
  addEventListener(_t: 'statechange', fn: () => void) {
    this.fns.push(fn);
  }
  setState(s: string) {
    this.state = s;
    for (const f of this.fns) f();
  }
}

class FakeReg implements RegistrationLike {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  private fns: (() => void)[] = [];
  addEventListener(_t: 'updatefound', fn: () => void) {
    this.fns.push(fn);
  }
  update = vi.fn(async () => undefined);
  found(w: FakeWorker) {
    this.installing = w;
    for (const f of this.fns) f();
  }
}

class FakeContainer implements ContainerLike {
  private fns: (() => void)[] = [];
  constructor(
    public controller: unknown,
    readonly reg: FakeReg | undefined,
  ) {}
  async getRegistration() {
    return this.reg;
  }
  register = vi.fn(async () => this.reg!);
  addEventListener(_t: 'controllerchange', fn: () => void) {
    this.fns.push(fn);
  }
  controllerChanged() {
    this.controller = {};
    for (const f of this.fns) f();
  }
}

function memoryFlags() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('update policy: a new version waits for the next launch', () => {
  it('an update found while the app runs is only reported, never activated', async () => {
    const reg = new FakeReg();
    const c = new FakeContainer({}, reg);
    const onWaiting = vi.fn();
    await registerShell(c, onWaiting);
    const w = new FakeWorker();
    reg.found(w);
    w.setState('installed');
    expect(onWaiting).toHaveBeenCalledOnce();
    expect(w.messages).toEqual([]); // no SKIP_WAITING in the middle of work
    expect(c.register).toHaveBeenCalledWith('./sw.js', { scope: './', updateViaCache: 'none' });
  });

  it('the first install (no controller yet) is not reported as an update', async () => {
    const reg = new FakeReg();
    const onWaiting = vi.fn();
    await registerShell(new FakeContainer(null, reg), onWaiting);
    const w = new FakeWorker();
    reg.found(w);
    w.setState('installed');
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it('a version already waiting at registration is reported', async () => {
    const reg = new FakeReg();
    reg.waiting = new FakeWorker();
    const onWaiting = vi.fn();
    await registerShell(new FakeContainer({}, reg), onWaiting);
    expect(onWaiting).toHaveBeenCalledOnce();
    expect(reg.waiting.messages).toEqual([]);
  });

  it('at launch a waiting version is activated and the page reloads once, before the app starts', async () => {
    const reg = new FakeReg();
    const c = new FakeContainer({}, reg);
    reg.waiting = new FakeWorker((m) => {
      if ((m as { type: string }).type === 'SKIP_WAITING') queueMicrotask(() => c.controllerChanged());
    });
    const reload = vi.fn();
    const flags = memoryFlags();
    expect(await activateWaitingOnLaunch(c, reload, flags, 1000, () => 5_000_000)).toBe(true);
    expect(reg.waiting.messages).toEqual([{ type: 'SKIP_WAITING' }]);
    expect(reload).toHaveBeenCalledOnce();
    expect(flags.m.get(RELOADED_KEY)).toBe('5000000');
  });

  it('no waiting version: the app starts at once, nothing is posted', async () => {
    const reload = vi.fn();
    expect(await activateWaitingOnLaunch(new FakeContainer({}, new FakeReg()), reload, memoryFlags())).toBe(false);
    expect(await activateWaitingOnLaunch(new FakeContainer(null, undefined), reload, memoryFlags())).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('no reload loop: right after an update reload the app starts without another one', async () => {
    const reg = new FakeReg();
    reg.waiting = new FakeWorker();
    const flags = memoryFlags();
    flags.setItem(RELOADED_KEY, String(1_000_000));
    const reload = vi.fn();
    expect(await activateWaitingOnLaunch(new FakeContainer({}, reg), reload, flags, 1000, () => 1_000_000 + 59_000)).toBe(false);
    expect(reg.waiting.messages).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('the app starts anyway if the new worker does not take over in time', async () => {
    const reg = new FakeReg();
    reg.waiting = new FakeWorker();
    const reload = vi.fn();
    expect(await activateWaitingOnLaunch(new FakeContainer({}, reg), reload, memoryFlags(), 20)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('an uncontrolled page activates the waiting worker without reloading', async () => {
    const reg = new FakeReg();
    reg.waiting = new FakeWorker();
    const reload = vi.fn();
    expect(await activateWaitingOnLaunch(new FakeContainer(null, reg), reload, memoryFlags())).toBe(false);
    expect(reg.waiting.messages).toEqual([{ type: 'SKIP_WAITING' }]);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('persistent storage and diagnostics text', () => {
  it('asks persist() only when not yet persisted; null without the API', async () => {
    let granted = false;
    const s = { persisted: vi.fn(async () => granted), persist: vi.fn(async () => (granted = true)) };
    expect(await requestPersistence(s)).toBe(true);
    expect(s.persist).toHaveBeenCalledOnce();
    expect(await requestPersistence(s)).toBe(true);
    expect(s.persist).toHaveBeenCalledOnce();
    expect(await requestPersistence(undefined)).toBeNull();
    expect(await requestPersistence({})).toBeNull();
  });

  it('diagnostics show the version and the waiting update', () => {
    const lines = shellDiagLines('7bc623c 2026-11-22 10:00Z', { sw: 'active', updateWaiting: true, persisted: true }, true);
    expect(lines[0]).toBe('Версия: 7bc623c 2026-11-22 10:00Z');
    expect(lines).toContain('Доступна новая версия — применится при перезапуске');
    expect(shellDiagLines('v', { sw: 'insecure', updateWaiting: false, persisted: null }, false).join('\n')).not.toContain('новая версия');
  });
});
