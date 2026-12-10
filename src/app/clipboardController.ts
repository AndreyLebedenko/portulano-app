// Copy, cut, duplicate and paste of blocks (step 10.1, Р-10.1, М-31), of the items of a canvas (step 10.2: the
// strokes selected with the lasso; step 10.4, Р-10.2: of the annotation strokes of the page too) and of the words
// of a text block (step 10.3): the commands of the selection panels, the "Вставить" button of the page panel
// (blocks and items), of the pen panel in canvas focus (items) and of the text panel in text focus (words), and
// the keys of an external keyboard.
// The logic is here and not in app.ts; everything the app knows (the page, the selection, the camera, the
// history, the toasts) comes through ClipboardHost, so the controller is tested without a DOM.
// There is one clipboard (the last record): copying items replaces a block in it and the other way round.
// Outside focus the commands are those of blocks, or of items while the lasso of the page has a selection; in
// canvas focus those of items, in text focus those of words. "Вставить" outside focus pastes what the clipboard
// holds: blocks, or items into the annotation layer.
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
//    itemsPosition). The pasted items are
//    selected. In a canvas, "Вставить" shrinks what does not fit the visible inner area (the same factor on both
//    axes, widths and quantization step as in a resize of the lasso; never enlarges, step 10.4); "Дублировать"
//    keeps the size, and so does a paste onto the page.
//  - Items on the page (step 10.4): the same, in page coordinates and the history of the page; the paste goes to
//    the centre of the visible area of the page. A page that would grow past the ceiling: a toast, nothing changes.
//  - Words (text focus, the selected word, handwritten or typed): the same four commands. Every command first
//    ends what is still being written (a typed word in the keyboard field, a pass in the zone) by the rules of
//    typing (3.5): it is put at the cursor or in place of the selected word (one history step of its own); the
//    selection is gone then (copy, cut and duplicate have nothing to work on) and the cursor stands after that
//    word, where "Вставить" puts the entry. "Вставить" puts the word at the CURSOR or, with a word selected by the
//    author's tap, in its place; the pasted word is selected, but by the clipboard (TextFocus.selectedByBuffer): the next "Вставить" puts a
//    copy right after it, so repeated pastes make a row of copies. "Дублировать" puts the copy right after the
//    original, or after the word the clipboard selected (it never replaces the selected word). "Вырезать": copy + the deletion of "Удалить слово" (the cursor stands where the
//    word was). Each is ONE step of the history of the block. A page that would grow past the ceiling: a toast,
//    nothing changes.
//  - Keys: Cmd/Ctrl + C, X, V, D outside focus (the lasso selection of the page comes first, else the block), in canvas focus and in text focus. In text focus the four
//    combinations are always stopped for the browser, also when there is nothing to do (its own paste would type
//    the text of the system clipboard into the keyboard field, which the app never reads); other keys type as before.
//    Which keys reach here at all is decided by shortcuts.ts (none while a dialog is open).
//  - Outside text focus a command that is going to work first ends the pen gesture that conflicts with it (a drag
//    of the lasso or of a block, the eraser), as undo does: such a gesture keeps what it took at pen-down, and what
//    was pasted or cut under it would be lost at its next move. An ink stroke still being drawn conflicts with
//    nothing: it goes on and is saved at pen up, as its own step after the command's.

import { AnnotationLayer } from '../model/annotations';
import { canvasHasGroups, scaleGroups, type ItemGroup } from '../model/canvasItems';
import type { CanvasObject } from '../model/canvasObject';
import {
  ITEMS_OFFSET_PX,
  blocksEntry,
  canvasItemsEntry,
  decodeFlowItems,
  decodeItems,
  entryBounds,
  fitScale,
  flowItemsEntry,
  itemsPosition,
  pastePosition,
  placeItems,
  rectsIntersect,
  type ClipboardEntry,
} from '../model/clipboard';
import { pasteAnnotationItems, pasteBlocks, pasteCanvasItems, pasteFlowItems } from '../model/edits';
import type { Command } from '../model/history';
import type { Block, Page } from '../model/page';
import type { FlowItem } from '../model/textFlow';
import type { TextObject } from '../model/textObject';
import type { Rect, Vec } from '../view/camera';
import type { ClipboardStore } from './clipboardStore';
import { blockPng, copyToSystem, itemsPng, wordsPlainText, wordsPng, type SystemClipboardEnv } from './systemClipboard';

export interface ClipboardHost {
  /** The page being shown; null before it is loaded. */
  page(): Page | null;
  /** Where the camera is: on the page, in canvas focus, in text focus. */
  focusKind(): 'page' | 'canvas' | 'text';
  /** The block selected with "Выбор" (outside focus). */
  selected(): Block | null;
  /** The visible area of the page between the panels, page units. */
  view(): Rect;
  /** Ends the pen gesture that conflicts with a command (a lasso drag becomes its own step); an ink stroke goes on (penTools.gestureAfterCommand). */
  finishPen(): void;
  /** Deletes the selected block as ONE history step (what "Удалить" does). */
  deleteSelected(): void;
  /** Records an applied edit as one undo step of the page (or of the canvas `scope`) and saves it. */
  record(cmd: Command, scope?: Block): void;
  /** Pasted blocks are on the page: the "Выбор" tool is on, they are selected, the screen is redrawn. */
  showPasted(objs: readonly Block[]): void;
  /** The canvas in focus; null outside canvas focus. */
  canvas(): CanvasObject | null;
  /** What the lasso selected in the canvas in focus, or outside focus in the annotations of the page (the groups in their order); null when nothing. */
  itemSelection(): { obj: { readonly id: string }; groups: ItemGroup[] } | null;
  /**
   * Where items are looked at and pasted, in its own coordinates: the visible inner area of the canvas in focus at
   * the current depth, or outside focus the visible area of the page; and the scale (screen px per unit).
   */
  sheetView(): { view: Rect; scale: number };
  /** Deletes the lasso selection as ONE history step (what "Удалить" of the lasso does). */
  deleteItems(): void;
  /** Pasted items are in the canvas or in the annotations: the lasso tool is on, they are selected, the screen is redrawn. */
  showPastedItems(sheet: CanvasObject | AnnotationLayer, groups: readonly ItemGroup[]): void;
  /** Text focus: the block in focus, the selected word (index of the flow) and the gap of the cursor; null outside text focus. */
  text(): { obj: TextObject; selected: number | null; selectedByBuffer: boolean; cursor: number } | null;
  /** Text focus: ends the pass in the zone and the word being typed (they are put into the flow, one step each), see the file header. */
  settleText(): void;
  /** Deletes the selected word as ONE history step (what "Удалить слово" does). */
  deleteWord(): void;
  /** `count` words were put into the flow from gap `at`: the last one is selected, the cursor is after them, the line is in view. */
  showPastedWords(obj: TextObject, at: number, count: number): void;
  /** Is `target` the hidden field of the keyboard of the text block (the one field whose keys are the app's own)? */
  isTypingField(target: EventTarget | null | undefined): boolean;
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
  /** The picture of words (wordsPng); a fake in tests. */
  wordsPicture?: typeof wordsPng;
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

/** Is the "Вставить" button shown: a block in the clipboard and the page outside focus, canvas items and a canvas in focus or the page, or words and a text block in focus. */
export function pasteAvailable(entry: ClipboardEntry | null, focus: 'page' | 'canvas' | 'text'): boolean {
  return (entry?.kind === 'blocks' && focus === 'page') || (entry?.kind === 'canvas-items' && focus !== 'text') || (entry?.kind === 'flow-items' && focus === 'text');
}

/** What the entry holds, for the diagnostics line. */
function describe(e: ClipboardEntry): string {
  if (e.kind === 'blocks') return `блоков ${e.objects.length}`;
  if (e.kind === 'canvas-items') return `элементов canvas ${e.groups.reduce((n, g) => n + g.count, 0)}`;
  return `слов ${decodeFlowItems(e)?.length ?? 0}`;
}

/** The refusal at the ceiling of the page, worded as the pen and the keyboard do it: a typed word is named, a handwritten one is not (it has no text). */
function refusedText(items: readonly FlowItem[]): string {
  const first = items[0];
  if (items.length > 1) return 'Фраза не вставлена';
  return first?.type === 'text' ? `Слово «${first.text}» не вставлено` : 'Слово не вставлено';
}

/** Is the key pressed in a field of a form (a dialog), which keeps its own keys? */
export function isField(target: KeyLike['target']): boolean {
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
   * What is selected (a block outside focus, the lasso strokes in canvas focus, the word in text focus) goes into
   * both clipboards. False when nothing is selected. Call from the tap itself (the system write needs the gesture).
   */
  copy(): boolean {
    if (this.host.focusKind() === 'text') return this.copyWord();
    if (!this.hasSelection()) return false;
    this.host.finishPen();
    return this.onItems() ? this.copyItems() : this.copyBlock();
  }

  /** Outside text focus: is there something to copy (lasso items, or outside focus a block)? */
  private hasSelection(): boolean {
    return this.onItems() ? this.host.itemSelection() !== null : this.host.focusKind() === 'page' && this.host.selected() !== null;
  }

  /** Do the commands work on lasso items now: in canvas focus, and outside focus while the lasso of the page has a selection. */
  private onItems(): boolean {
    const focus = this.host.focusKind();
    return focus === 'canvas' || (focus === 'page' && this.host.itemSelection() !== null);
  }

  /** Copy, then delete what was copied: one history step. */
  cut(): void {
    const items = this.onItems();
    if (!this.copy()) return;
    const focus = this.host.focusKind();
    if (items) this.host.deleteItems();
    else if (focus === 'text') this.host.deleteWord();
    else this.host.deleteSelected();
  }

  /** Copy, then paste (next to the original when it is in sight, else at the centre; a word right after the original): one history step. */
  duplicate(): void {
    const items = this.onItems();
    if (!this.copy()) return;
    const focus = this.host.focusKind();
    if (items) this.pasteItemsEntry(true);
    else if (focus === 'text') this.pasteWordsEntry(true);
    else this.pasteEntry(true);
  }

  /** Pastes the clipboard: blocks outside focus, canvas items in canvas focus or outside it, words in text focus (nothing otherwise). */
  paste(): void {
    if (!this.canPaste) return;
    const focus = this.host.focusKind();
    if (focus !== 'text') this.host.finishPen(); // before the place and the copies already there are looked at
    if (this._entry?.kind === 'canvas-items') this.pasteItemsEntry(false);
    else if (focus === 'text') {
      this.host.settleText(); // what is still being written lands first: the entry goes after it (or in place of the word it replaces)
      this.pasteWordsEntry(false);
    } else this.pasteEntry(false);
  }

  /**
   * A key press. True when it was a command of the clipboard and was carried out (the browser's own action is
   * then stopped); false when it is not, or it does not apply (in a field of a dialog, a held key, nothing to
   * copy). In text focus the four combinations are stopped for the browser even when there is nothing to do and
   * when the key is held (a repeat carries out nothing).
   */
  key(e: KeyLike): boolean {
    if (e.isComposing) return false;
    const focus = this.host.focusKind();
    if (focus === 'text') return this.textKey(e);
    if (e.repeat) return false;
    if (isField(e.target)) return false;
    const c = commandOfKey(e);
    if (!c) return false;
    const has = c === 'paste' ? this.canPaste : this.hasSelection();
    if (!has) return false;
    e.preventDefault();
    this[c]();
    return true;
  }

  /**
   * A key in text focus. The keys of the block go to its hidden keyboard field, so that field is not "a field of a
   * dialog"; any other field keeps its own keys. The browser's own copy, cut and paste in the keyboard field would
   * change the word being typed or type the text of the system clipboard into it, so the combinations never reach it.
   */
  private textKey(e: KeyLike): boolean {
    if (isField(e.target) && !this.host.isTypingField(e.target)) return false;
    const c = commandOfKey(e);
    if (!c) return false;
    e.preventDefault();
    if (e.repeat) return false; // a held key does no command again, but never reaches the browser's own paste either
    if (!(c === 'paste' ? this.canPaste : this.host.text()?.selected != null)) return false;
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
    const scale = this.host.sheetView().scale;
    this.toSystem(() => picture(sel.groups, scale));
    return true;
  }

  /**
   * The selected word of the block in text focus goes into both clipboards (as a picture; a typed word as text too).
   * What is still being written ends first (see the file header), so a word that replaced the selected one leaves
   * nothing selected: there is nothing to copy then.
   */
  private copyWord(): boolean {
    this.host.settleText();
    const page = this.host.page();
    const t = this.host.text();
    const item = t && t.selected !== null ? t.obj.items[t.selected] : undefined;
    if (!page || !t || !item) return false;
    const e = flowItemsEntry([item], page.pageId, t.obj.id, this.env.now());
    if (!e) return false;
    this.remember(e);
    const picture = this.env.wordsPicture ?? wordsPng;
    const words = [item];
    this.toSystem(() => picture(words, (it) => t.obj.widthOf(it)), wordsPlainText(words));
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
   * Pastes the items into the canvas in focus, or outside focus into the annotations of the page. The place is in
   * the coordinates of that sheet (in a canvas, at the depth the author is at): the centre of what is visible; for
   * `duplicate` (the copy was just made from the selection, whose frame is `e.from`) a screen-sized step from the
   * selection when its frame is in sight. A paste into a canvas is shrunk to fit what is visible there (never
   * enlarged); the page and "Дублировать" keep the size.
   */
  private pasteItemsEntry(duplicate: boolean): void {
    const e = this._entry;
    const page = this.host.page();
    const onPage = this.host.focusKind() === 'page';
    const sheet = onPage ? page?.annotations : this.host.canvas();
    if (e?.kind !== 'canvas-items' || !page || !sheet) return;
    if (sheet.broken) return this.host.toast(onPage ? 'Аннотации не прочитались и открыты только для просмотра' : 'Блок не прочитался и открыт только для просмотра');
    const decoded = decodeItems(e);
    if (!decoded) return;
    const { view, scale } = this.host.sheetView();
    const k = onPage || duplicate ? 1 : fitScale(e.from, view);
    const relative = scaleGroups(decoded, k);
    const corner: Vec = { x: e.from.x, y: e.from.y };
    const holds = (p: Vec) => canvasHasGroups(sheet, placeItems(relative, p)); // a copy already lies there: the next step
    const anchor = duplicate && rectsIntersect(e.from, view) ? corner : null;
    const at = itemsPosition({ w: e.from.w * k, h: e.from.h * k }, view, anchor, ITEMS_OFFSET_PX / scale, holds);
    const res = sheet instanceof AnnotationLayer ? pasteAnnotationItems(page, e, at) : pasteCanvasItems(sheet, e, at, k);
    if (!res) return this.host.toast(onPage ? `Здесь нельзя: страница не больше ${this.host.ceilingText}` : 'Не удалось вставить');
    this.host.record(res.cmd, sheet instanceof AnnotationLayer ? undefined : sheet);
    this.host.showPastedItems(sheet, res.groups);
  }

  /**
   * Puts the words of the entry into the block in text focus: at the cursor, in place of the selected word, or
   * (`duplicate`: the copy was just made from the selected word) right after it; a word selected by the clipboard
   * (the previous paste) is not replaced either, the copy goes right after it. The pasted word is selected.
   * A page that would grow past the ceiling: a toast; the flow, the cursor and the selection stay as they were.
   */
  private pasteWordsEntry(duplicate: boolean): void {
    const e = this._entry;
    const page = this.host.page();
    const t = this.host.text();
    if (e?.kind !== 'flow-items' || !page || !t) return;
    const items = decodeFlowItems(e);
    if (!items) return;
    if (t.obj.broken) return this.host.toast('Блок не прочитался и открыт только для просмотра');
    let at = t.cursor;
    let replace = false;
    if (t.selected !== null) {
      if (duplicate || t.selectedByBuffer) at = t.selected + 1; // after the word; a word the clipboard selected is never replaced by the next paste
      else {
        at = t.selected;
        replace = true;
      }
    }
    const cmd = pasteFlowItems(page, t.obj, items, at, replace);
    if (!cmd) return this.host.toast(`${refusedText(items)}: страница не больше ${this.host.ceilingText}`);
    this.host.record(cmd, t.obj);
    this.host.showPastedWords(t.obj, at, items.length);
  }

  /** The record goes to the device in the background; a failure only shows in the diagnostics (the clipboard works in memory). */
  private persist(e: ClipboardEntry): void {
    this.store.save(e).catch((err: unknown) => (this.line = `Буфер: не сохранился на устройстве (${String(err)})`));
  }

  /** The PNG of what was copied into the system clipboard; started here, inside the gesture. */
  private toSystem(picture: () => Promise<{ blob: Blob; width: number; height: number }>, text: string | null = null): void {
    void copyToSystem(picture, this.env.system, text).then((r) => {
      const what = this._entry ? describe(this._entry) : 'пуст';
      this.line = r.ok
        ? `Буфер: ${what}; в системный буфер: PNG ${r.width}×${r.height}, ${(r.bytes / 1024).toFixed(1)} КБ${text === null ? '' : ' и текст'}`
        : `Буфер: ${what}; в системный буфер не записан (${r.reason})`;
    });
  }
}
