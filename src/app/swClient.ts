// Service Worker registration and the update policy (Р-4.4, М-20) on the page side.
// The browser API is passed in (narrow interfaces), so the policy is tested in Node.
//
// Policy: a new shell version installs in the background and WAITS; the diagnostics
// say "доступна новая версия — применится при перезапуске". At the next launch, before
// the app starts, the waiting worker is told to activate (SKIP_WAITING) and the page
// reloads once with the new shell. Nothing is applied in the middle of work. User data
// (IndexedDB) is not touched by the update.

export const SW_URL = './sw.js';
/** sessionStorage key: when this tab last reloaded for an update (ms), against reload loops. */
export const RELOADED_KEY = 'whiteboard-sw-reloaded';
/** No second update reload within this time after the previous one. */
export const RELOAD_GUARD_MS = 60_000;
/** How long to wait for the new worker to take over at launch before starting anyway. */
export const ACTIVATE_TIMEOUT_MS = 3000;
/** Minimal interval between update checks when the app comes back to the foreground. */
export const UPDATE_CHECK_MS = 60 * 60 * 1000;

export interface WorkerLike {
  readonly state: string;
  postMessage(msg: unknown): void;
  addEventListener(type: 'statechange', fn: () => void): void;
}

export interface RegistrationLike {
  readonly waiting: WorkerLike | null;
  readonly installing: WorkerLike | null;
  addEventListener(type: 'updatefound', fn: () => void): void;
  update(): Promise<unknown>;
}

export interface ContainerLike {
  readonly controller: unknown;
  getRegistration(): Promise<RegistrationLike | undefined>;
  register(url: string, options: { scope: string; updateViaCache: 'none' }): Promise<RegistrationLike>;
  addEventListener(type: 'controllerchange', fn: () => void): void;
}

export interface FlagStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SwMode = 'insecure' | 'unsupported' | 'dev' | 'registering' | 'active' | 'error';

export interface ShellStatus {
  sw: SwMode;
  /** A new version is installed and waits for the next launch. */
  updateWaiting: boolean;
  /** navigator.storage.persisted(); null — the API is unavailable. */
  persisted: boolean | null;
  error?: string;
}

/**
 * At launch: if a new version is waiting (installed during an earlier session), let it
 * take over and reload. Resolves true when the page is about to reload (do not start
 * the app); false otherwise, also when the worker did not take over in `timeoutMs`.
 */
export async function activateWaitingOnLaunch(
  c: ContainerLike,
  reload: () => void,
  flags: FlagStore | null,
  timeoutMs = ACTIVATE_TIMEOUT_MS,
  now: () => number = Date.now,
): Promise<boolean> {
  const reg = await c.getRegistration();
  const waiting = reg?.waiting;
  if (!waiting) return false;
  if (!c.controller) {
    // The page is not controlled (e.g. a hard reload): nothing to reload, just activate.
    waiting.postMessage({ type: 'SKIP_WAITING' });
    return false;
  }
  const last = Number(flags?.getItem(RELOADED_KEY) ?? NaN);
  if (now() - last < RELOAD_GUARD_MS) return false; // just reloaded for an update: no loop
  return new Promise<boolean>((resolve) => {
    let settled = false;
    c.addEventListener('controllerchange', () => {
      if (settled) return;
      settled = true;
      try {
        flags?.setItem(RELOADED_KEY, String(now()));
      } catch {
        /* storage unavailable: reload anyway */
      }
      reload();
      resolve(true);
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, timeoutMs);
    waiting.postMessage({ type: 'SKIP_WAITING' });
  });
}

/**
 * Registers the worker and reports a new version that installed while the app runs.
 * It is NOT activated: it waits for the next launch.
 */
export async function registerShell(c: ContainerLike, onUpdateWaiting: () => void): Promise<RegistrationLike> {
  const hadController = c.controller !== null && c.controller !== undefined;
  const reg = await c.register(SW_URL, { scope: './', updateViaCache: 'none' });
  if (reg.waiting && hadController) onUpdateWaiting();
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener('statechange', () => {
      // 'installed' with a controller = an update (without one it is the first install).
      if (w.state === 'installed' && c.controller) onUpdateWaiting();
    });
  });
  return reg;
}

export interface StorageLike {
  persisted?(): Promise<boolean>;
  persist?(): Promise<boolean>;
}

/** Asks for persistent storage (once granted it stays); returns persisted() or null if unsupported. */
export async function requestPersistence(s: StorageLike | undefined): Promise<boolean | null> {
  if (!s?.persisted || !s.persist) return null;
  if (await s.persisted()) return true;
  await s.persist();
  return s.persisted();
}

const SW_TEXT: Record<SwMode, string> = {
  insecure: 'нет — страница открыта не по HTTPS, без сети не запустится',
  unsupported: 'нет — браузер не поддерживает Service Worker',
  dev: 'нет — режим разработки (npm run dev)',
  registering: 'регистрируется…',
  active: 'да, оболочка в кэше',
  error: 'ошибка',
};

export function shellDiagLines(version: string, s: ShellStatus, standalone: boolean): string[] {
  const lines = [
    `Версия: ${version}`,
    `Офлайн (Service Worker): ${SW_TEXT[s.sw]}${s.error ? `: ${s.error}` : ''}`,
  ];
  if (s.updateWaiting) lines.push('Доступна новая версия — применится при перезапуске');
  lines.push(
    `Постоянное хранилище: ${s.persisted === null ? 'API нет' : s.persisted ? 'да' : 'нет (браузер может удалить данные)'}`,
    `Запуск: ${standalone ? 'установленное приложение' : 'вкладка браузера'}`,
  );
  return lines;
}
