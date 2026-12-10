// Tool panels. In canvas focus: the full pen panel (pen, eraser, lasso, 3 widths,
// 4 colours). In text focus: the text panel (the pen writes in the input zone; the
// pen tap moves the cursor / selects a word; "Копировать", "Вырезать", "Дублировать" and "Удалить слово" while a
// word is selected (step 10.3); "Клавиатура" raises the on-screen keyboard, step 3.5). Outside focus: the page toolbar (Р-6.10, Р-5.5): select,
// quick pen, lasso, eraser, new canvas, new text, plus width and colour for annotations.
// While the lasso is the tool, the page panel and the pen panel have "Выделить всё" (step 10.4; off while the
// sheet has no strokes).
// The page panel also has "Вставить" (only while the clipboard holds a block or canvas items, steps 10.1, 10.4); the pen panel has
// "Вставить" too (only while the clipboard holds items of a canvas, step 10.2), and so has the text panel (only
// while it holds a word, step 10.3): one command, which one it is depends on the focus.
// All end with "Отменить" / "Повторить" (disabled when there is nothing to undo/redo).

import { crumbLabel, type Crumb, type Breadcrumbs } from '../view/breadcrumbs';
import { COLORS, WIDTHS_PX, colorHex } from './scene';

export type FocusTool = 'pen' | 'eraser' | 'lasso';
export type PageTool = 'select' | 'quickPen' | 'lasso' | 'eraser' | 'newCanvas' | 'newText';
/** Which bottom panel is shown: outside focus, in canvas focus, in text focus. */
export type BarMode = 'page' | 'canvas' | 'text';

export interface ToolState {
  focusTool: FocusTool;
  focusWidth: number;
  focusColor: number;
  pageTool: PageTool;
  annWidth: number;
  annColor: number;
}

export function initialTools(): ToolState {
  return { focusTool: 'pen', focusWidth: WIDTHS_PX[1], focusColor: COLORS[0], pageTool: 'quickPen', annWidth: WIDTHS_PX[1], annColor: COLORS[2] };
}

interface Btn {
  el: HTMLButtonElement;
  on: () => boolean;
}

function makeBar(
  bar: HTMLElement,
  tools: readonly { label: string; on: () => boolean; pick: () => void }[],
  width: { get: () => number; set: (w: number) => void },
  color: { get: () => number; set: (c: number) => void },
  changed: () => void,
): Btn[] {
  const btns: Btn[] = [];
  const mk = (label: string, cls: string, on: () => boolean, onClick: () => void, style = '') => {
    const el = document.createElement('button');
    el.className = cls;
    el.innerHTML = label;
    if (style) el.setAttribute('style', style);
    el.addEventListener('click', () => {
      onClick();
      changed();
    });
    bar.appendChild(el);
    btns.push({ el, on });
  };
  for (const t of tools) mk(t.label, 'tool', t.on, t.pick);
  for (const w of WIDTHS_PX) {
    mk(`<span class="dot" style="width:${w + 4}px;height:${w + 4}px"></span>`, 'width', () => width.get() === w, () => width.set(w));
  }
  for (const c of COLORS) mk('', 'color', () => color.get() === c, () => color.set(c), `background:${colorHex(c)}`);
  return btns;
}

export interface UndoActions {
  undo: () => void;
  redo: () => void;
  /** Text panel: delete the selected word. */
  deleteWord: () => void;
  /** Text panel: copy, cut, duplicate the selected word (step 10.3; the clipboard controller carries them out). */
  copy: () => void;
  cut: () => void;
  duplicate: () => void;
  /** Text panel: show / hide the on-screen keyboard. */
  keyboard: () => void;
  /** "Выделить всё" of the page panel and of the pen panel, shown while the lasso is the tool. */
  selectAll: () => void;
  /** "Вставить" of the page panel (a block or strokes, steps 10.1, 10.4), of the pen panel (canvas items, step 10.2) and of the text panel (a word, step 10.3). */
  paste: () => void;
}

function undoButtons(bar: HTMLElement, a: UndoActions): { undo: HTMLButtonElement; redo: HTMLButtonElement } {
  const mk = (label: string, onClick: () => void) => {
    const el = document.createElement('button');
    el.className = 'history';
    el.textContent = label;
    el.addEventListener('click', onClick);
    bar.appendChild(el);
    return el;
  };
  return { undo: mk('Отменить', a.undo), redo: mk('Повторить', a.redo) };
}

/** Gap kept between the bottom toolbar and framed content / floating panels, px. */
const BAR_GAP = 8;

export class Toolbars {
  private readonly penBtns: Btn[];
  private readonly pageBtns: Btn[];
  private readonly history: { undo: HTMLButtonElement; redo: HTMLButtonElement }[];
  private readonly deleteWord: HTMLButtonElement;
  /** "Копировать", "Вырезать", "Дублировать" of the text panel: on while a word is selected. */
  private readonly wordButtons: HTMLButtonElement[];
  private readonly keyboard: HTMLButtonElement;
  private readonly paste: HTMLButtonElement;
  private readonly pasteItems: HTMLButtonElement;
  private readonly pasteWord: HTMLButtonElement;
  private readonly selectAllPage: HTMLButtonElement;
  private readonly selectAllPen: HTMLButtonElement;
  private readonly label: HTMLSpanElement;

  constructor(
    readonly state: ToolState,
    private readonly penbar: HTMLElement,
    private readonly pagebar: HTMLElement,
    private readonly textbar: HTMLElement,
    changed: () => void,
    undo: UndoActions,
  ) {
    const s = state;
    this.penBtns = makeBar(
      penbar,
      [
        { label: 'Перо', on: () => s.focusTool === 'pen', pick: () => (s.focusTool = 'pen') },
        { label: 'Ластик', on: () => s.focusTool === 'eraser', pick: () => (s.focusTool = 'eraser') },
        { label: 'Лассо', on: () => s.focusTool === 'lasso', pick: () => (s.focusTool = 'lasso') },
      ],
      { get: () => s.focusWidth, set: (w) => ((s.focusWidth = w), (s.focusTool = 'pen')) },
      { get: () => s.focusColor, set: (c) => ((s.focusColor = c), (s.focusTool = 'pen')) },
      changed,
    );
    this.pageBtns = makeBar(
      pagebar,
      [
        { label: 'Выбор', on: () => s.pageTool === 'select', pick: () => (s.pageTool = 'select') },
        { label: 'Быстрое перо', on: () => s.pageTool === 'quickPen', pick: () => (s.pageTool = 'quickPen') },
        { label: 'Лассо', on: () => s.pageTool === 'lasso', pick: () => (s.pageTool = 'lasso') },
        { label: 'Ластик', on: () => s.pageTool === 'eraser', pick: () => (s.pageTool = 'eraser') },
        { label: 'Новый canvas', on: () => s.pageTool === 'newCanvas', pick: () => (s.pageTool = 'newCanvas') },
        { label: 'Новый текст', on: () => s.pageTool === 'newText', pick: () => (s.pageTool = 'newText') },
      ],
      { get: () => s.annWidth, set: (w) => ((s.annWidth = w), (s.pageTool = 'quickPen')) },
      { get: () => s.annColor, set: (c) => ((s.annColor = c), (s.pageTool = 'quickPen')) },
      changed,
    );
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = 'Пишите в зоне ввода';
    textbar.appendChild(label);
    this.label = label;
    this.keyboard = document.createElement('button');
    this.keyboard.textContent = 'Клавиатура';
    this.keyboard.addEventListener('click', undo.keyboard);
    textbar.appendChild(this.keyboard);
    // A mouse press on the panel must not take the focus from the keyboard field (touch never does).
    textbar.addEventListener('mousedown', (e) => e.preventDefault());
    this.wordButtons = (
      [
        ['Копировать', undo.copy],
        ['Вырезать', undo.cut],
        ['Дублировать', undo.duplicate],
      ] as const
    ).map(([label, onClick]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', onClick);
      textbar.appendChild(b);
      return b;
    });
    this.deleteWord = document.createElement('button');
    this.deleteWord.textContent = 'Удалить слово';
    this.deleteWord.addEventListener('click', undo.deleteWord);
    textbar.appendChild(this.deleteWord);
    const hiddenButton = (bar: HTMLElement, label: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.classList.add('hidden'); // shown by update
      b.addEventListener('click', onClick);
      bar.appendChild(b);
      return b;
    };
    this.selectAllPage = hiddenButton(pagebar, 'Выделить всё', undo.selectAll);
    this.selectAllPen = hiddenButton(penbar, 'Выделить всё', undo.selectAll);
    const pasteButton = (bar: HTMLElement) => hiddenButton(bar, 'Вставить', undo.paste); // while the clipboard holds what this panel can paste
    this.paste = pasteButton(pagebar);
    this.pasteItems = pasteButton(penbar);
    this.pasteWord = pasteButton(textbar);
    this.history = [undoButtons(penbar, undo), undoButtons(pagebar, undo), undoButtons(textbar, undo)];
  }

  /** Screen strip taken by the visible bottom toolbar (1 or 2 rows) plus a small gap, px. */
  bottomInset(viewH: number): number {
    const bar = [this.penbar, this.textbar].find((b) => !b.classList.contains('hidden')) ?? this.pagebar;
    const r = bar.getBoundingClientRect();
    return (r.height > 0 ? Math.max(0, viewH - r.top) : 0) + BAR_GAP;
  }

  /** `hasStrokes`: the sheet of the lasso (the canvas in focus, the annotations of the page) has something to select. */
  update(mode: BarMode, ready: boolean, canUndo: boolean, canRedo: boolean, wordSelected = false, keyboardOpen = false, canPaste = false, hasStrokes = false): void {
    this.selectAllPage.classList.toggle('hidden', mode !== 'page' || this.state.pageTool !== 'lasso');
    this.selectAllPen.classList.toggle('hidden', mode !== 'canvas' || this.state.focusTool !== 'lasso');
    this.selectAllPage.disabled = this.selectAllPen.disabled = !hasStrokes;
    this.paste.classList.toggle('hidden', !canPaste || mode !== 'page');
    this.pasteItems.classList.toggle('hidden', !canPaste || mode !== 'canvas');
    this.pasteWord.classList.toggle('hidden', !canPaste || mode !== 'text');
    this.deleteWord.disabled = !wordSelected;
    for (const b of this.wordButtons) b.disabled = !wordSelected;
    this.keyboard.classList.toggle('on', keyboardOpen);
    this.label.textContent = keyboardOpen ? 'Набор с клавиатуры' : 'Пишите в зоне ввода';
    this.penbar.classList.toggle('hidden', mode !== 'canvas');
    this.textbar.classList.toggle('hidden', mode !== 'text');
    this.pagebar.classList.toggle('hidden', mode !== 'page' || !ready);
    for (const b of [...this.penBtns, ...this.pageBtns]) b.el.classList.toggle('on', b.on());
    for (const h of this.history) {
      h.undo.disabled = !canUndo;
      h.redo.disabled = !canRedo;
    }
  }
}

/** Breadcrumb buttons (focus only); ×1 first. */
export function renderCrumbs(el: HTMLElement, crumbs: Breadcrumbs | null, onClick: (c: Crumb, index: number) => void): void {
  el.textContent = '';
  if (!crumbs) return;
  crumbs.crumbs.forEach((c, i) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '›';
      el.appendChild(sep);
    }
    const btn = document.createElement('button');
    btn.textContent = crumbLabel(c.scale);
    btn.addEventListener('click', () => onClick(c, i));
    el.appendChild(btn);
  });
}

const TOAST_MS = 2500;

/** Short hint at the bottom (refused object/stroke, transfer done). */
export class Toast {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly el: HTMLElement) {}

  show(msg: string): void {
    this.el.textContent = msg;
    this.el.classList.remove('hidden');
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.el.classList.add('hidden'), TOAST_MS);
  }
}
