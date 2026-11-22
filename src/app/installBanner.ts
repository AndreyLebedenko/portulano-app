// Install instruction (Р-1.2, М-21): when the app runs in a browser tab instead of
// as an installed PWA, a small dismissible banner at the top says how to install it.
// It does not cover the drawing area beyond its own strip and takes no pen input.

export type InstallPlatform = 'ios' | 'android' | 'other';

/** iPadOS Safari reports itself as Macintosh; touch points tell it from a Mac. */
export function installPlatform(userAgent: string, maxTouchPoints: number): InstallPlatform {
  if (/iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(userAgent)) return 'android';
  return 'other';
}

const IOS = 'iPad / iPhone, Safari: «Поделиться» → «На экран „Домой“» → «Добавить».';
const ANDROID = 'Android, Chrome: меню ⋮ → «Установить приложение» (или «Добавить на главный экран»).';

export function installText(p: InstallPlatform): string {
  const how = p === 'ios' ? IOS : p === 'android' ? ANDROID : `${IOS} ${ANDROID}`;
  return `Установите приложение на домашний экран — из вкладки браузер может удалить данные. ${how}`;
}

export const DISMISSED_KEY = 'whiteboard-install-banner-dismissed';

function dismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** Shows the banner unless the app is installed or the banner was closed before. */
export function showInstallBanner(standalone: boolean): void {
  if (standalone || dismissed()) return;
  const bar = document.createElement('div');
  bar.id = 'install-banner';
  const text = document.createElement('span');
  text.textContent = installText(installPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0));
  const close = document.createElement('button');
  close.textContent = '×';
  close.title = 'Закрыть';
  close.addEventListener('click', () => {
    bar.remove();
    try {
      localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      /* not remembered: shows again next time */
    }
  });
  bar.append(text, close);
  document.body.append(bar);
}
