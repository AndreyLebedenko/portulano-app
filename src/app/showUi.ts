// The screen side of the push presentation (step 9.3): the window of the show (without a show: start, share
// the frame; during one: the state, the link, copy / share / QR code, and apart from them the end), the dialog
// for the owner key and the full-screen QR code for the viewers in the room. During a show the window stands by
// the pult (showPult.ts), otherwise beside the column. All decisions are in showControl.ts; this module only
// draws what it says and passes the taps back.
// Needs a browser; checked on a real device (README, К-19).

import { browserQueueEnv } from './frameQueue';
import { iconButton, type IconName } from './icons';
import { drawQr, encodeQr } from './qr';
import { createRelayClient } from './relayClient';
import { ShowControl, type MenuAction, type MenuItem, type MenuModel, type ShowPlatform, type ShowUi as ShowUiPort, type ShowView } from './showControl';
import type { ShowPult } from './showPult';
import { ShowStore } from './showStore';
import type { FrameTaker } from './snapshot';
import { PageStore } from './storage';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** The pictograms of the menu; "Поделиться кадром" and "Поделиться ссылкой" are never shown together. */
const ACTION_ICONS: Record<MenuAction, IconName> = {
  start: 'startShow',
  shareFrame: 'share',
  copyLink: 'link',
  shareLink: 'share',
  qr: 'qr',
  end: 'endShow',
};

export interface ShowUiParts {
  /** The pult at the top left (hidden without a show). */
  pult: Pick<ShowPult, 'render'>;
  /** "Забыть ключ" in the diagnostics panel. */
  forget: HTMLButtonElement;
  toast(message: string): void;
  /** A show is going on or not (called on every change of its state). */
  live(live: boolean): void;
  /** The key dialog closed: the app may take the keyboard focus back. */
  dialogClosed(): void;
}

export class ShowUi implements ShowUiPort {
  private control: ShowControl | null = null;
  private menu: HTMLElement | null = null;
  private backdrop: HTMLElement | null = null;

  constructor(private readonly p: ShowUiParts) {
    p.forget.addEventListener('click', () => void this.control?.forgetKey());
  }

  bind(control: ShowControl): void {
    this.control = control;
  }

  toast(message: string): void {
    this.p.toast(message);
  }

  render(view: ShowView): void {
    this.p.pult.render(view);
    this.p.live(view.live); // after the pult is on screen: the app measures it
    if (!view.live && this.menu && this.control) this.closeMenu();
    else if (this.menu) this.fillMenu(this.menu, this.control!.menu());
  }

  confirmEnd(queued: number): boolean {
    const tail = queued > 0 ? ` Ещё не отправлено кадров: ${queued}, они пропадут.` : '';
    return confirm(`Завершить показ? Реле удалит все кадры, и зрители потеряют ленту. Отменить нельзя.${tail}`);
  }

  // ---------- menu ----------

  openMenu(): void {
    if (!this.control) return;
    this.closeMenu();
    const backdrop = el('div', 'overlay-backdrop');
    backdrop.addEventListener('pointerdown', () => this.closeMenu());
    const menu = el('div', 'show-menu');
    menu.id = 'show-menu';
    this.fillMenu(menu, this.control.menu());
    document.body.append(backdrop, menu);
    this.backdrop = backdrop;
    this.menu = menu;
  }

  private fillMenu(menu: HTMLElement, model: MenuModel): void {
    menu.textContent = '';
    menu.classList.toggle('at-pult', this.control?.view().live ?? false);
    for (const line of model.info) {
      const p = el('div', line.startsWith('http') ? 'show-link' : 'show-state', line);
      menu.append(p);
    }
    const button = (item: MenuItem) => {
      const pick = () => {
        this.closeMenu();
        void this.control?.act(item.action);
      };
      return iconButton(item.label, ACTION_ICONS[item.action], pick, item.action === 'end' ? 'end' : '');
    };
    const row = (items: MenuItem[], className: string) => {
      const actions = el('div', className);
      actions.append(...items.map(button));
      menu.append(actions);
    };
    row(model.items.filter((i) => i.action !== 'end'), 'show-actions');
    // "Завершить показ" cannot be undone: it stands apart, under a line.
    const end = model.items.filter((i) => i.action === 'end');
    if (end.length > 0) {
      menu.append(el('hr', 'show-divider'));
      row(end, 'show-actions show-end');
    }
  }

  private closeMenu(): void {
    this.menu?.remove();
    this.backdrop?.remove();
    this.menu = this.backdrop = null;
  }

  // ---------- owner key ----------

  askKey(retry: boolean): Promise<string | null> {
    return new Promise((resolve) => {
      const backdrop = el('div', 'overlay-backdrop dim');
      const box = el('form', 'key-dialog');
      box.append(el('div', 'key-title', 'Ключ владельца реле'));
      box.append(
        el(
          'div',
          'key-text',
          retry
            ? 'Реле не приняло ключ. Вставьте его ещё раз (возможно, ключ сменили).'
            : 'Вставьте ключ один раз: он сохранится на этом устройстве, и больше его спрашивать не будут.',
        ),
      );
      const input = el('input');
      input.type = 'password';
      input.name = 'relay-owner-key';
      input.autocomplete = 'off';
      input.setAttribute('autocapitalize', 'off');
      input.setAttribute('autocorrect', 'off');
      input.spellcheck = false;
      input.setAttribute('aria-label', 'Ключ владельца реле');
      const row = el('div', 'key-row');
      const ok = iconButton('Начать показ', 'startShow', () => {}, 'primary'); // a tap submits the form
      ok.type = 'submit';
      const cancel = iconButton('Отмена', 'close', () => close(null));
      cancel.type = 'button';
      row.append(ok, cancel);
      box.append(input, row);
      const close = (value: string | null) => {
        input.value = '';
        backdrop.remove();
        box.remove();
        this.p.dialogClosed();
        resolve(value);
      };
      box.addEventListener('submit', (e) => {
        e.preventDefault();
        close(input.value.trim() || null);
      });
      backdrop.addEventListener('pointerdown', () => close(null));
      document.body.append(backdrop, box);
      input.focus();
    });
  }

  // ---------- QR ----------

  showQr(link: string): void {
    let qr;
    try {
      qr = encodeQr(link);
    } catch {
      this.p.toast('Ссылка слишком длинная для QR-кода: скопируйте её');
      return;
    }
    const screen = el('div', 'qr-screen');
    const side = Math.floor(Math.min(window.innerWidth, window.innerHeight * 0.8) * 0.94);
    const dpr = window.devicePixelRatio || 1;
    const canvas = el('canvas');
    canvas.width = Math.round(side * dpr);
    canvas.height = Math.round(side * dpr);
    canvas.style.width = `${side}px`;
    canvas.style.height = `${side}px`;
    const ctx = canvas.getContext('2d');
    if (ctx) drawQr(ctx, qr, canvas.width);
    screen.append(canvas, el('div', 'qr-link', link), el('div', 'qr-hint', 'Нажмите, чтобы закрыть'));
    const close = () => {
      screen.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    screen.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.append(screen);
  }
}

/** Copy, "Поделиться" and the address of this page in the browser. */
export function browserPlatform(): ShowPlatform {
  return {
    href: () => location.href,
    async copy(text) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const t = document.createElement('textarea');
      t.value = text;
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.append(t);
      t.select();
      const ok = document.execCommand('copy');
      t.remove();
      if (!ok) throw new Error('copy failed');
    },
    shareLink: typeof navigator.share === 'function' ? (url) => navigator.share({ url }) : undefined,
  };
}

/** The show of the app: the relay, the device storage, the screen, the frames of the screen; restores a show that was going before a restart. */
export function createShowControl(ui: ShowUi, frames: Pick<FrameTaker, 'capture' | 'show'>): ShowControl {
  const control = new ShowControl({
    client: createRelayClient(),
    store: new ShowStore(() => PageStore.open()),
    ui,
    platform: browserPlatform(),
    capture: () => frames.capture(),
    shareFrame: () => frames.show(),
    queueEnv: browserQueueEnv,
    wall: () => Date.now(),
    tick: () => performance.now(),
  });
  ui.bind(control);
  void control.restore();
  return control;
}
