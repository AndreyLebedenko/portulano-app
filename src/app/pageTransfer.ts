// "Выгрузить .wbpage" / "Загрузить .wbpage" in the diagnostics panel (Р-2.1, М-29).
// Export: the page on screen (pending edits saved first) → <title or date>.wbpage,
// shared with navigator.share({files}) where it can, else downloaded via a link.
// Import: a chosen file replaces the user's page (same pageId and object ids) after a
// confirmation that names the current page and its block count; undo history is cleared.

import { WBPAGE_EXT, readWbpage, writeWbpage } from '../format/wbpage';
import { decodeInk } from '../ink/codec';
import { Page } from '../model/page';
import { replaceUserPage, type PageSession } from './session';
import { measureTyped } from './textMetrics';
import { renderThumb } from './thumb';

export interface TransferHost {
  /** The page on screen after its pending edits were written; null while none is loaded. */
  flushedPage(): Promise<Page | null>;
  /** The user's page (not the К-5 test page). */
  userPage(): Page | null;
  /** Saves the user's pending edits (before the page is replaced). */
  flushUser(): Promise<void>;
  /** Shows the new user page; clears undo history. */
  showUserSession(s: PageSession, errors: string[]): void;
  saveError(e: unknown): void;
  report(text: string): void;
}

const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g;

/** File name: the page title (characters not allowed in file names replaced), or the date. */
export function exportFileName(title: string, now: Date): string {
  // Leading dots (hidden files) and trailing dots/spaces (dropped by Windows, ugly before the extension) go.
  const t = title.replace(FORBIDDEN, '_').trim().replace(/^\.+/, '').replace(/[.\s]+$/, '');
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `${t || date}${WBPAGE_EXT}`;
}

function download(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export class PageTransfer {
  private busy = false;
  /** Prepared file waiting for a tap on "Поделиться файлом" (share needs a fresh gesture). */
  private pending: File | null = null;
  private readonly shareBtn: HTMLButtonElement;
  private readonly picker: HTMLInputElement;

  constructor(
    private readonly host: TransferHost,
    exportBtn: HTMLElement,
    importBtn: HTMLElement,
  ) {
    this.shareBtn = document.createElement('button');
    this.shareBtn.textContent = 'Поделиться файлом';
    this.shareBtn.classList.add('hidden');
    this.shareBtn.addEventListener('click', () => void this.sharePending());
    exportBtn.after(this.shareBtn);
    // No `accept`: iPadOS greys out files with an unknown extension such as .wbpage.
    this.picker = document.createElement('input');
    this.picker.type = 'file';
    this.picker.hidden = true;
    this.picker.addEventListener('change', () => {
      const f = this.picker.files?.[0];
      this.picker.value = '';
      if (f) void this.importFile(f);
    });
    importBtn.after(this.picker);
    exportBtn.addEventListener('click', () => void this.exportPage());
    importBtn.addEventListener('click', () => this.picker.click());
  }

  private async exportPage(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.setPending(null);
    try {
      const page = await this.host.flushedPage();
      if (!page) return this.host.report('Страница ещё не загружена.');
      this.host.report('Готовлю файл…');
      const thumb = await renderThumb(page).catch(() => undefined);
      const bytes = writeWbpage(page.toStored(), thumb);
      const file = new File([bytes as Uint8Array<ArrayBuffer>], exportFileName(page.title, new Date()), { type: 'application/zip' });
      const info = `${file.name}: ${(bytes.length / 1024).toFixed(1)} КБ, блоков ${page.live.length}`;
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          this.host.report(`Выгружено: ${info}`);
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return this.host.report('Выгрузка отменена.');
          // Typically NotAllowedError: the tap is "too old" after preparing the file.
          this.setPending(file);
          this.host.report(`Файл готов (${info}). Нажмите «Поделиться файлом».`);
        }
      } else {
        download(file);
        this.host.report(`Скачано: ${info}`);
      }
    } catch (e) {
      this.host.report(`Не удалось выгрузить: ${String(e)}`);
    } finally {
      this.busy = false;
    }
  }

  private setPending(f: File | null): void {
    this.pending = f;
    this.shareBtn.classList.toggle('hidden', f === null);
  }

  private async sharePending(): Promise<void> {
    const f = this.pending;
    if (!f) return;
    try {
      await navigator.share({ files: [f] });
      this.setPending(null);
      this.host.report(`Выгружено: ${f.name}`);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      download(f);
      this.setPending(null);
      this.host.report(`Поделиться не удалось (${String(e)}), файл скачан: ${f.name}`);
    }
  }

  private async importFile(file: File): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const stored = await readWbpage(new Uint8Array(await file.arrayBuffer()));
      const errors: string[] = [];
      const page = Page.fromStored(stored, errors, Date.now, undefined, decodeInk, measureTyped);
      const cur = this.host.userPage();
      const question = cur
        ? `Текущая страница «${cur.title}» (блоков: ${cur.live.length}) будет заменена страницей «${page.title}» из файла (блоков: ${page.live.length}). Отменить нельзя. Продолжить?`
        : `Текущая страница будет заменена страницей «${page.title}» из файла (блоков: ${page.live.length}). Продолжить?`;
      if (!confirm(question)) return this.host.report('Загрузка отменена.');
      await this.host.flushUser();
      const session = await replaceUserPage(page, (e) => this.host.saveError(e));
      this.host.showUserSession(session, errors);
      this.host.report(`Загружено из ${file.name}: «${page.title}», блоков ${page.live.length}.${errors.length ? ' Есть ошибки — см. выше.' : ''}`);
    } catch (e) {
      this.host.report(`Файл не загружен: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.busy = false;
    }
  }
}
