// Copy, cut, duplicate and paste of blocks (step 10.1, Р-10.1, М-31): the commands of the selection
// panel, the "Вставить" button of the page panel and the keys of an external keyboard. The logic is
// here and not in app.ts; everything the app knows (the page, the selection, the camera, the history,
// the toasts) comes through ClipboardHost, so the controller is tested without a DOM.
//
//  - Копировать: the selected block goes into the application clipboard (kept in IndexedDB) and, as a
//    PNG, into the system clipboard (systemClipboard.ts).
//  - Вырезать: copy, then the block is deleted — ONE history step (the same command as "Удалить").
//  - Дублировать: copy, then paste next to the original at once — ONE history step (the paste);
//    the clipboard is updated too (decision of the task: it is "copy + paste").
//  - Вставить: a new block with new ids, on top, in the centre of the visible area or, when its original
//    is in sight, shifted right and down from it (model/clipboard.ts); selected at once. ONE history step.
//  - Keys: Cmd/Ctrl + C, X, V, D on the page (no block in focus). In focus (text: the keys type; canvas: the
//    lasso of 10.2 will own them) they do nothing here and the browser is not stopped.

import { blocksEntry, entryBounds, originalBounds, pastePosition, rectsIntersect, type ClipboardEntry } from '../model/clipboard';
import { pasteBlocks } from '../model/edits';
import type { Command } from '../model/history';
import type { Block, Page } from '../model/page';
import type { Rect } from '../view/camera';
import type { ClipboardStore } from './clipboardStore';
import { blockPng, copyToSystem, type SystemClipboardEnv } from './systemClipboard';

export interface ClipboardHost {
  /** The page being shown; null before it is loaded. */
  page(): Page | null;
  /** Where the camera is: on the page, in canvas focus, in text focus. */
  focusKind(): 'page' | 'canvas' | 'text';
  /** The block selected with "Выбор" (outside focus). */
  selected(): Block | null;
  /** The visible area of the page between the panels, page units. */
  view(): Rect;
  /** Deletes the selected block as ONE history step (what "Удалить" does). */
  deleteSelected(): void;
  /** Records an applied edit as one undo step of the page and saves it. */
  record(cmd: Command): void;
  /** Pasted blocks are on the page: the "Выбор" tool is on, they are selected, the screen is redrawn. */
  showPasted(objs: readonly Block[]): void;
  toast(message: string): void;
  /** The state of the buttons changed (the clipboard got or lost content). */
  refresh(): void;
  /** "не больше 20 480 × 20 480" for the refusal message. */
  ceilingText: string;
}

export interface ClipboardEnv {
  system: SystemClipboardEnv | null;
  /** The picture of a block (blockPng); a fake in tests. */
  picture?: typeof blockPng;
  now(): number;
}

/** The part of a keydown event this module reads. */
export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  /** The element the key was pressed in: a field of a dialog keeps its own keys. */
  target?: EventTarget | null;
  preventDefault(): void;
}

export type ClipboardCommand = 'copy' | 'cut' | 'paste' | 'duplicate';

const KEYS: Record<string, ClipboardCommand> = { c: 'copy', x: 'cut', v: 'paste', d: 'duplicate' };

/** Which command a key press is, by the key alone: Cmd (Apple) or Ctrl (others) + C, X, V, D with no other modifier. */
export function commandOfKey(e: Pick<KeyLike, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): ClipboardCommand | null {
  if (e.altKey || e.shiftKey || e.metaKey === e.ctrlKey) return null; // exactly one of Cmd / Ctrl
  return KEYS[e.key.toLowerCase()] ?? null;
}

/** Is the "Вставить" button shown: there is a block in the clipboard and the page is outside focus. */
export function pasteAvailable(entry: ClipboardEntry | null, focus: 'page' | 'canvas' | 'text'): boolean {
  return entry?.kind === 'blocks' && focus === 'page';
}

function isField(target: KeyLike['target']): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true);
}

export class ClipboardController {
  private _entry: ClipboardEntry | null = null;
  private line = 'Буфер: пуст';

  constructor(
    private readonly host: ClipboardHost,
    private readonly store: ClipboardStore,
    private readonly env: ClipboardEnv,
  ) {}

  /** Reads the record kept on the device (at start); a pasted block can be inserted once this is done. */
  async load(): Promise<void> {
    const e = await this.store.load();
    if (e && !this._entry) {
      this._entry = e;
      this.line = `Буфер: блоков ${e.objects.length}, с прошлого запуска`;
      this.host.refresh();
    }
  }

  get entry(): ClipboardEntry | null {
    return this._entry;
  }

  get canPaste(): boolean {
    return pasteAvailable(this._entry, this.host.focusKind());
  }

  /** Line of the diagnostics panel. */
  diagLine(): string {
    return this.line;
  }

  /** The selected block goes into both clipboards. False when nothing is selected. Call from the tap itself (the system write needs the gesture). */
  copy(): boolean {
    const page = this.host.page();
    const b = this.host.selected();
    if (!page || !b || b.deleted) return false;
    const e = blocksEntry([b], page.pageId, this.env.now());
    if (!e) return false;
    this._entry = e;
    this.line = `Буфер: блоков ${e.objects.length}`;
    this.host.refresh();
    this.persist(e);
    this.toSystem(b);
    return true;
  }

  /** Copy, then delete the block: one history step. */
  cut(): void {
    if (this.copy()) this.host.deleteSelected();
  }

  /** Copy, then paste next to the original: one history step. */
  duplicate(): void {
    if (this.copy()) this.pasteEntry(true);
  }

  /** Pastes the clipboard (outside focus only). */
  paste(): void {
    if (this.canPaste) this.pasteEntry(false);
  }

  /**
   * A key press on the page. True when it was a command of the clipboard and was carried out (the browser's own
   * action is then stopped); false when it is not, or it does not apply (in focus, in a field, nothing to copy).
   */
  key(e: KeyLike): boolean {
    if (e.repeat || e.isComposing || isField(e.target) || this.host.focusKind() !== 'page') return false;
    const c = commandOfKey(e);
    if (!c) return false;
    const has = c === 'paste' ? this.canPaste : this.host.selected() !== null;
    if (!has) return false;
    e.preventDefault();
    this[c]();
    return true;
  }

  private pasteEntry(nextToOriginal: boolean): void {
    const e = this._entry;
    const page = this.host.page();
    const b = e && entryBounds(e);
    if (!e || !page || !b) return;
    const view = this.host.view();
    const orig = originalBounds(e, page);
    const anchor = orig && (nextToOriginal || rectsIntersect(orig, view)) ? orig : null;
    const at = pastePosition(
      b,
      view,
      anchor,
      page.live.map((o) => o.bounds),
      (r) => page.canPlace(r),
    );
    const res = at && pasteBlocks(page, e, at);
    if (!res) return this.host.toast(`Здесь нельзя: страница не больше ${this.host.ceilingText}`);
    this.host.record(res.cmd);
    this.host.showPasted(res.objs);
  }

  /** The record goes to the device in the background; a failure only shows in the diagnostics (the clipboard works in memory). */
  private persist(e: ClipboardEntry): void {
    this.store.save(e).catch((err: unknown) => (this.line = `Буфер: не сохранился на устройстве (${String(err)})`));
  }

  /** The PNG of the block into the system clipboard; started here, inside the gesture. */
  private toSystem(b: Block): void {
    const picture = this.env.picture ?? blockPng;
    void copyToSystem(() => picture(b), this.env.system).then((r) => {
      this.line = r.ok
        ? `Буфер: блоков ${this._entry?.objects.length ?? 0}; в системный буфер: PNG ${r.width}×${r.height}, ${(r.bytes / 1024).toFixed(1)} КБ`
        : `Буфер: блоков ${this._entry?.objects.length ?? 0}; в системный буфер не записан (${r.reason})`;
    });
  }
}
