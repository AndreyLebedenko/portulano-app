// PWA shell on the page: Service Worker (only in a secure context and only in the
// production build), the update applied at the next launch, persistent storage.
// The policy itself is in swClient.ts.

import {
  UPDATE_CHECK_MS,
  activateWaitingOnLaunch,
  registerShell,
  requestPersistence,
  type ContainerLike,
  type ShellStatus,
} from './swClient';

export interface Shell {
  readonly status: ShellStatus;
  /** The page reloads to apply a waiting update: do not start the app. */
  readonly reloading: boolean;
}

export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function sessionFlags(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export async function startShell(): Promise<Shell> {
  const status: ShellStatus = { sw: 'registering', updateWaiting: false, persisted: null };
  void requestPersistence(navigator.storage)
    .then((p) => (status.persisted = p))
    .catch(() => (status.persisted = null));

  if (!window.isSecureContext) status.sw = 'insecure';
  else if (!('serviceWorker' in navigator)) status.sw = 'unsupported';
  else if (!import.meta.env.PROD) status.sw = 'dev';
  if (status.sw !== 'registering') return { status, reloading: false };

  const c = navigator.serviceWorker as unknown as ContainerLike;
  try {
    if (await activateWaitingOnLaunch(c, () => location.reload(), sessionFlags())) return { status, reloading: true };
  } catch (e) {
    status.error = String(e); // not fatal: the app starts with the current shell
  }
  registerShell(c, () => (status.updateWaiting = true))
    .then((reg) => {
      status.sw = 'active';
      let lastCheck = Date.now();
      // An installed app is often resumed, not relaunched: look for updates when it comes back.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - lastCheck < UPDATE_CHECK_MS) return;
        lastCheck = Date.now();
        reg.update().catch(() => undefined); // offline: try next time
      });
    })
    .catch((e: unknown) => {
      status.sw = 'error';
      status.error = String(e);
    });
  return { status, reloading: false };
}
