// Copy, cut, duplicate and paste of blocks (step 10.1, Р-10.1, М-31) and of the items of a canvas (step 10.2:
// the strokes selected with the lasso): the commands of the selection panels, the "Вставить" button of the
// page panel (blocks) and of the pen panel in canvas focus (items), and the keys of an external keyboard.
// The logic is here and not in app.ts; everything the app knows (the page, the selection, the camera, the
// history, the toasts) comes through ClipboardHost, so the controller is tested without a DOM.
// There is one clipboard (the last record): copying items replaces a block in it and the other way round.
// Outside focus the commands are those of blocks, in canvas focus those of items, in text focus none.
//
//  - Копировать: the selected block goes into the application clipboard (kept in IndexedDB) and, as a
//    PNG, into the system clipboard (systemClipboard.ts).
//  - Вырезать: copy, then the block is deleted — ONE history step (the same command as "Удалить").
//  - Дублировать: copy, then paste at once — ONE history step (the paste); the clipboard is updated too
//    (decision of the task: it is "copy + paste"). The copy goes right and down from the original when the
//    original is in sight, and into the centre of the visible area when it is not (as "Вставить").
//  - Вставить: a new block with new ids, on top, ALWAYS in the centre of the visible area, whether its
//    original is in sight or not (model/clipboard.ts); selected at once. ONE history step.
//  - Items (canvas focus, the lasso selection): the same four commands with the same meaning, the paste is
//    ONE step of the history of the canvas; "Вставить" always goes to the centre of the visible inner area at
//    the current depth; "Дублировать" ITEMS_OFFSET_PX (screen px) right and down from the selection when it is
//    in sight (else the centre); a repeated paste goes along the same diagonal (model/clipboard.ts,
//    itemsPosition). The pasted items stay
//    the size they had (local units are not scaled; the step of quantization is theirs). They are selected.
//  - Keys: Cmd/Ctrl + C, X, V, D outside focus and in canvas focus. In text focus the keys type: they do
//    nothing here and the browser is not stopped.

import { canvasHasGroups, type ItemGroup } from '../model/canvasItems';
import type { CanvasObject } from '../model/canvasObject';
import {
  ITEMS_OFFSET_PX,
  blocksEntry,
  canvasItemsEntry,
  decodeItems,
  entryBounds,
  itemsPosition,
  pastePosition,
  placeItems,
  rectsIntersect,
  type ClipboardEntry,
} from '../model/clipboard';
import { pasteBlocks, pasteCanvasItems } from '../model/edits';
import type { Command } from '../model/history';
import type { Block, Page } from '../model/page';
import type { Rect, Vec } from '../view/camera';
import type { ClipboardStore } from './clipboardStore';
import { blockPng, copyToSystem, itemsPng, type SystemClipboardEnv } from './systemClipboard';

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
  /** Records an applied edit as one undo step of the page (or of the canvas `scope`) and saves it. */
  record(cmd: Command, scope?: Block): void;
  /** Pasted blocks are on the page: the "Выбор" tool is on, they are selected, the screen is redrawn. */
  showPasted(objs: readonly Block[]): void;
  /** The canvas in focus; null outside canvas focus. */
  canvas(): CanvasObject | null;
  /** What the lasso selected in the canvas in focus (the groups in the order of the canvas); null when nothing. */
  itemSelection(): { obj: CanvasObject; groups: ItemGroup[] } | null;
  /** The visible inner area of the canvas in its local coordinates at the current depth, and the scale (screen px per local unit). */
  canvasView(): { view: Rect; scale: number };
  /** Deletes the lasso selection as ONE history step (what "Удалить" of the lasso does). */
  deleteItems(): void;
  /** Pasted items are in the canvas: the lasso tool is on, they are selected, the screen is redrawn. */
  showPastedItems(canvas: CanvasObject, groups: readonly ItemGroup[]): void;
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
  /** The picture of selected items (itemsPng); a fake in tests. */
  itemsPicture?: typeof itemsPng;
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

/** Is the "Вставить" button shown: a block in the clipboard and the page outside focus, or canvas items and a canvas in focus. */
export function pasteAvailable(entry: ClipboardEntry | null, focus: 'page' | 'canvas' | 'text'): boolean {
  return (entry?.kind === 'blocks' && focus === 'page') || (entry?.kind === 'canvas-items' && focus === 'canvas');
}

/** What the entry holds, for the diagnostics line. */
function describe(e: ClipboardEntry): string {
  return e.kind === 'blocks' ? `блоков ${e.objects.length}` : `элементов canvas ${e.groups.reduce((n, g) => n + g.count, 0)}`;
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
      this.line = `Буфер: ${describe(e)}, с прошлого запуска`;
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

  /**
   * What is selected (a block outside focus, the lasso strokes in canvas focus) goes into both clipboards. False
   * when nothing is selected. Call from the tap itself (the system write needs the gesture).
   */
  copy(): boolean {
    return this.host.focusKind() === 'canvas' ? this.copyItems() : this.copyBlock();
  }

  /** Copy, then delete what was copied: one history step. */
  cut(): void {
    if (!this.copy()) return;
    if (this.host.focusKind() === 'canvas') this.host.deleteItems();
    else this.host.deleteSelected();
  }

  /** Copy, then paste (next to the original when it is in sight, else at the centre): one history step. */
  duplicate(): void {
    if (!this.copy()) return;
    if (this.host.focusKind() === 'canvas') this.pasteItemsEntry(true);
    else this.pasteEntry(true);
  }

  /** Pastes the clipboard: blocks outside focus, canvas items in canvas focus (nothing otherwise). */
  paste(): void {
    if (!this.canPaste) return;
    if (this.host.focusKind() === 'canvas') this.pasteItemsEntry(false);
    else this.pasteEntry(false);
  }

  /**
   * A key press. True when it was a command of the clipboard and was carried out (the browser's own action is
   * then stopped); false when it is not, or it does not apply (in text focus, in a field, nothing to copy).
   */
  key(e: KeyLike): boolean {
    if (e.repeat || e.isComposing || isField(e.target)) return false;
    const focus = this.host.focusKind();
    if (focus === 'text') return false;
    const c = commandOfKey(e);
    if (!c) return false;
    const has = c === 'paste' ? this.canPaste : focus === 'canvas' ? this.host.itemSelection() !== null : this.host.selected() !== null;
    if (!has) return false;
    e.preventDefault();
    this[c]();
    return true;
  }

  private copyBlock(): boolean {
    const page = this.host.page();
    const b = this.host.selected();
    if (!page || !b || b.deleted) return false;
    const e = blocksEntry([b], page.pageId, this.env.now());
    if (!e) return false;
    this.remember(e);
    const picture = this.env.picture ?? blockPng;
    this.toSystem(() => picture(b));
    return true;
  }

  private copyItems(): boolean {
    const page = this.host.page();
    const sel = this.host.itemSelection();
    if (!page || !sel) return false;
    const e = canvasItemsEntry(sel.groups, page.pageId, sel.obj.id, this.env.now());
    if (!e) return false;
    this.remember(e);
    const picture = this.env.itemsPicture ?? itemsPng;
    const scale = this.host.canvasView().scale;
    this.toSystem(() => picture(sel.groups, scale));
    return true;
  }

  /** The entry becomes the content of the clipboard; its record goes to the device. */
  private remember(e: ClipboardEntry): void {
    this._entry = e;
    this.line = `Буфер: ${describe(e)}`;
    this.host.refresh();
    this.persist(e);
  }

  /**
   * `duplicate`: the copy was just made from the selected block, so the original is where it was copied from
   * (the bounds of the entry); the copy goes next to it when it is in sight. A paste never looks for the original.
   */
  private pasteEntry(duplicate: boolean): void {
    const e = this._entry;
    const page = this.host.page();
    const b = e && entryBounds(e);
    if (!e || !page || !b) return;
    const view = this.host.view();
    const anchor = duplicate && rectsIntersect(b, view) ? b : null;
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

  /**
   * Pastes the items into the canvas in focus. The place is local to the canvas at the depth the author is at: the
   * centre of what is visible; for `duplicate` (the copy was just made from the selection, whose frame is
   * `e.from`) a screen-sized step from the selection when its frame is in sight.
   */
  private pasteItemsEntry(duplicate: boolean): void {
    const e = this._entry;
    const canvas = this.host.canvas();
    if (e?.kind !== 'canvas-items' || !canvas) return;
    if (canvas.broken) return this.host.toast('Блок не прочитался и открыт только для просмотра');
    const relative = decodeItems(e);
    if (!relative) return;
    const { view, scale } = this.host.canvasView();
    const corner: Vec = { x: e.from.x, y: e.from.y };
    const holds = (p: Vec) => canvasHasGroups(canvas, placeItems(relative, p)); // a copy already lies there: the next step
    const anchor = duplicate && rectsIntersect(e.from, view) ? corner : null;
    const at = itemsPosition(e.from, view, anchor, ITEMS_OFFSET_PX / scale, holds);
    const res = pasteCanvasItems(canvas, e, at);
    if (!res) return this.host.toast('Не удалось вставить');
    this.host.record(res.cmd, canvas);
    this.host.showPastedItems(canvas, res.groups);
  }

  /** The record goes to the device in the background; a failure only shows in the diagnostics (the clipboard works in memory). */
  private persist(e: ClipboardEntry): void {
    this.store.save(e).catch((err: unknown) => (this.line = `Буфер: не сохранился на устройстве (${String(err)})`));
  }

  /** The PNG of what was copied into the system clipboard; started here, inside the gesture. */
  private toSystem(picture: () => Promise<{ blob: Blob; width: number; height: number }>): void {
    void copyToSystem(picture, this.env.system).then((r) => {
      const what = this._entry ? describe(this._entry) : 'пуст';
      this.line = r.ok
        ? `Буфер: ${what}; в системный буфер: PNG ${r.width}×${r.height}, ${(r.bytes / 1024).toFixed(1)} КБ`
        : `Буфер: ${what}; в системный буфер не записан (${r.reason})`;
    });
  }
}
