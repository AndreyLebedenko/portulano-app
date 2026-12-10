// Tool panels (step 11, Р-5.6): buttons with pictograms (icons.ts) in two small groups.
//
// The column at the right edge, all modes: "Меню", "Выбор" (outside focus) or "Выйти из фокуса" (in focus, at
// the same place), "Отменить" / "Повторить" (disabled when there is nothing to undo/redo), "Вставить" (outside
// text focus, only while the clipboard holds what can be pasted there) and "Показать" (snapshot.ts drives the
// button itself). The places of "Вставить" and "Показать" are kept while they are hidden, so nothing jumps.
//
// At the bottom, outside focus (the page toolbar, Р-6.10, Р-5.5) and in canvas focus (the pen panel): pen (the
// quick pen on the page), pen style, eraser, lasso, and while the lasso is the tool "Выделить всё" (step 10.4;
// off while the sheet has no strokes). "Стиль пера" shows the colour and the width and opens a small panel with
// 3 widths and 4 colours; picking there switches to the pen.
//
// In text focus: the text panel (the pen writes in the input zone; the pen tap moves the cursor / selects a
// word): "Клавиатура" (step 3.5), "Копировать", "Вырезать", "Дублировать" and "Удалить слово" while a word is
// selected (step 10.3), "Вставить" while the clipboard holds a word.
//
// "Меню": "Новый canvas", "Новый текст" (outside focus) and "Диагностика". While a new block is waiting to be
// put, the button of the menu shows that tool.

import { crumbLabel, type Crumb, type Breadcrumbs } from '../view/breadcrumbs';
import { placeColumn } from '../view/layout';
import { icon, type IconName } from './icons';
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

export interface ToolbarElements {
  /** The column at the right edge; `show` is moved to its end. */
  column: HTMLElement;
  show: HTMLElement;
  penbar: HTMLElement;
  pagebar: HTMLElement;
  textbar: HTMLElement;
  /** The panel of "Стиль пера". */
  stylebar: HTMLElement;
  /** The list of "Меню" and the layer under it that takes a touch outside it. */
  menu: HTMLElement;
  backdrop: HTMLElement;
}

export interface ToolActions {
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
  /** "Вставить" of the column (a block or strokes outside focus, canvas items in canvas focus) and of the text panel (a word). */
  paste: () => void;
  /** "Выйти из фокуса". */
  exit: () => void;
  /** "Диагностика" of the menu. */
  diagnostics: () => void;
}

const COLOR_NAMES = ['Чёрный', 'Синий', 'Красный', 'Зелёный'];

/** Diameter of the dot of "Стиль пера" for a pen width, px. */
const styleDot = (width: number) => width * 2 + 8;

interface Btn {
  el: HTMLButtonElement;
  on: () => boolean;
}

function button(label: string, name: IconName | null, onClick: () => void, cls = ''): HTMLButtonElement {
  const el = document.createElement('button');
  el.className = cls ? `icon ${cls}` : 'icon';
  if (name) el.innerHTML = icon(name);
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('click', onClick);
  return el;
}

/** Gap kept between the bottom toolbar or the column and framed content / floating panels, px. */
const BAR_GAP = 8;

export class Toolbars {
  private mode: BarMode = 'page';
  /** Buttons that are highlighted while their tool is the current one. */
  private readonly toolBtns: Btn[] = [];
  private readonly history: { undo: HTMLButtonElement; redo: HTMLButtonElement };
  private readonly select: HTMLButtonElement;
  private readonly exit: HTMLButtonElement;
  private readonly menuButton: HTMLButtonElement;
  private readonly menuItems: { el: HTMLButtonElement; tool: PageTool | null }[];
  private readonly paste: HTMLButtonElement;
  private readonly pasteWord: HTMLButtonElement;
  private readonly deleteWord: HTMLButtonElement;
  /** "Копировать", "Вырезать", "Дублировать" of the text panel: on while a word is selected. */
  private readonly wordButtons: HTMLButtonElement[];
  private readonly keyboard: HTMLButtonElement;
  private readonly selectAllPage: HTMLButtonElement;
  private readonly selectAllPen: HTMLButtonElement;
  /** "Стиль пера" of the page panel and of the pen panel. */
  private readonly styleButtons: HTMLButtonElement[] = [];
  /** The widths and colours of the style panel; they work on the pen of the current mode. */
  private readonly styleChoices: Btn[] = [];
  private styleOpen = false;
  /** The tool under which the style panel was opened (or left by a pick in it): another one closes it. */
  private styleTool = '';
  private menuOpen = false;

  constructor(
    readonly state: ToolState,
    private readonly els: ToolbarElements,
    changed: () => void,
    actions: ToolActions,
  ) {
    const s = state;
    const { column, show, penbar, pagebar, textbar, stylebar, menu, backdrop } = els;
    const add = (bar: HTMLElement, el: HTMLButtonElement) => {
      bar.appendChild(el);
      return el;
    };
    /** A button that picks a tool and is highlighted while it is the current one. */
    const tool = (bar: HTMLElement, label: string, name: IconName, on: () => boolean, pick: () => void) => {
      const el = add(
        bar,
        button(label, name, () => {
          pick();
          changed();
        }),
      );
      this.toolBtns.push({ el, on });
      return el;
    };

    // the column
    this.menuButton = add(column, button('Меню', 'menu', () => (this.menuOpen ? this.closeMenu() : this.openMenu())));
    this.select = tool(column, 'Выбор', 'select', () => s.pageTool === 'select', () => (s.pageTool = 'select'));
    this.exit = add(column, button('Выйти из фокуса', 'exit', actions.exit, 'hidden'));
    this.history = { undo: add(column, button('Отменить', 'undo', actions.undo)), redo: add(column, button('Повторить', 'redo', actions.redo)) };
    this.paste = add(column, button('Вставить', 'paste', actions.paste, 'keep-slot hidden')); // shown by update
    show.innerHTML = icon('show');
    column.appendChild(show);

    // the bottom panels
    const styleButton = (bar: HTMLElement) => void this.styleButtons.push(add(bar, button('Стиль пера', null, () => this.toggleStyle())));
    const selectAllButton = (bar: HTMLElement) => add(bar, button('Выделить всё', 'selectAll', actions.selectAll, 'hidden')); // shown by update
    tool(pagebar, 'Быстрое перо', 'pen', () => s.pageTool === 'quickPen', () => (s.pageTool = 'quickPen'));
    styleButton(pagebar);
    tool(pagebar, 'Ластик', 'eraser', () => s.pageTool === 'eraser', () => (s.pageTool = 'eraser'));
    tool(pagebar, 'Лассо', 'lasso', () => s.pageTool === 'lasso', () => (s.pageTool = 'lasso'));
    this.selectAllPage = selectAllButton(pagebar);
    tool(penbar, 'Перо', 'pen', () => s.focusTool === 'pen', () => (s.focusTool = 'pen'));
    styleButton(penbar);
    tool(penbar, 'Ластик', 'eraser', () => s.focusTool === 'eraser', () => (s.focusTool = 'eraser'));
    tool(penbar, 'Лассо', 'lasso', () => s.focusTool === 'lasso', () => (s.focusTool = 'lasso'));
    this.selectAllPen = selectAllButton(penbar);

    // the style panel
    const choice = (el: HTMLButtonElement, on: () => boolean) => void this.styleChoices.push({ el: add(stylebar, el), on });
    /** A pick switches to the pen and keeps the panel open. */
    const pick = (page: () => void, canvas: () => void) => () => {
      if (this.mode === 'canvas') {
        canvas();
        s.focusTool = 'pen';
      } else {
        page();
        s.pageTool = 'quickPen';
      }
      this.styleTool = this.currentTool();
      changed();
    };
    for (const w of WIDTHS_PX) {
      const el = button(`Толщина ${w}`, null, pick(() => (s.annWidth = w), () => (s.focusWidth = w)), 'width');
      el.innerHTML = `<span class="dot" style="width:${w + 4}px;height:${w + 4}px"></span>`;
      choice(el, () => this.penStyle().width === w);
    }
    COLORS.forEach((c, i) => {
      const el = button(COLOR_NAMES[i]!, null, pick(() => (s.annColor = c), () => (s.focusColor = c)), 'color');
      el.setAttribute('style', `background:${colorHex(c)}`);
      choice(el, () => this.penStyle().color === c);
    });

    // the text panel
    this.keyboard = add(textbar, button('Клавиатура', 'keyboard', actions.keyboard));
    // A mouse press on the panel must not take the focus from the keyboard field (touch never does).
    textbar.addEventListener('mousedown', (e) => e.preventDefault());
    this.wordButtons = [
      add(textbar, button('Копировать', 'copy', actions.copy)),
      add(textbar, button('Вырезать', 'cut', actions.cut)),
      add(textbar, button('Дублировать', 'duplicate', actions.duplicate)),
    ];
    this.deleteWord = add(textbar, button('Удалить слово', 'deleteWord', actions.deleteWord));
    this.pasteWord = add(textbar, button('Вставить', 'paste', actions.paste, 'hidden'));

    // the menu
    const item = (label: string, name: IconName, tool: PageTool | null, onClick: () => void) => {
      const el = button(label, name, () => {
        this.closeMenu();
        onClick();
      });
      el.className = 'item';
      el.innerHTML = `${icon(name)}<span>${label}</span>`;
      return { el: add(menu, el), tool };
    };
    const arm = (t: PageTool) => () => {
      s.pageTool = t;
      changed();
    };
    this.menuItems = [
      item('Новый canvas', 'newCanvas', 'newCanvas', arm('newCanvas')),
      item('Новый текст', 'newText', 'newText', arm('newText')),
      item('Диагностика', 'diagnostics', null, actions.diagnostics),
    ];
    backdrop.addEventListener('pointerdown', () => this.closeMenu());
  }

  private currentTool(): string {
    return this.mode === 'canvas' ? this.state.focusTool : this.state.pageTool;
  }

  /** Width and colour of the pen of the current mode. */
  private penStyle(): { width: number; color: number } {
    const s = this.state;
    return this.mode === 'canvas' ? { width: s.focusWidth, color: s.focusColor } : { width: s.annWidth, color: s.annColor };
  }

  // ---------- the style panel and the menu ----------

  private toggleStyle(): void {
    this.styleOpen = !this.styleOpen;
    this.styleTool = this.currentTool();
    this.renderStyle();
  }

  /** The pen touched the sheet (the stroke goes on), another tool or another mode: the style panel goes. */
  closeStyle(): void {
    if (!this.styleOpen) return;
    this.styleOpen = false;
    this.renderStyle();
  }

  private renderStyle(): void {
    this.els.stylebar.classList.toggle('hidden', !this.styleOpen);
    const { width, color } = this.penStyle();
    const d = styleDot(width);
    for (const b of this.styleButtons) {
      b.innerHTML = `<span class="dot" style="width:${d}px;height:${d}px;background:${colorHex(color)}"></span>`;
      b.classList.toggle('on', this.styleOpen);
    }
    for (const c of this.styleChoices) c.el.classList.toggle('on', c.on());
  }

  private openMenu(): void {
    this.closeStyle();
    this.setMenu(true);
  }

  private closeMenu(): void {
    this.setMenu(false);
  }

  private setMenu(open: boolean): void {
    this.menuOpen = open;
    this.els.menu.classList.toggle('hidden', !open);
    this.els.backdrop.classList.toggle('hidden', !open);
  }

  // ---------- layout ----------

  /** Screen strip taken by the visible bottom toolbar (1 or 2 rows) plus a small gap, px. */
  bottomInset(viewH: number): number {
    const bar = [this.els.penbar, this.els.textbar].find((b) => !b.classList.contains('hidden')) ?? this.els.pagebar;
    const r = bar.getBoundingClientRect();
    return (r.height > 0 ? Math.max(0, viewH - r.top) : 0) + BAR_GAP;
  }

  /**
   * Puts the column (view/layout.ts: `ceiling` is the bottom of the minimap, `floor` what is taken at the
   * bottom by the input zone, its panel and the keyboard) and returns the strip it takes at the right, px.
   */
  layoutColumn(viewW: number, viewH: number, ceiling: number, floor: number): number {
    const p = placeColumn(viewH, ceiling, floor);
    const { column, menu } = this.els;
    column.style.gridTemplateColumns = `repeat(${p.columns}, 44px)`;
    column.style.top = menu.style.top = `${p.top}px`; // the menu opens beside its button
    const r = column.getBoundingClientRect();
    return r.width > 0 ? Math.max(0, viewW - r.left) + BAR_GAP : 0;
  }

  /** `hasStrokes`: the sheet of the lasso (the canvas in focus, the annotations of the page) has something to select. */
  update(mode: BarMode, ready: boolean, canUndo: boolean, canRedo: boolean, wordSelected = false, keyboardOpen = false, canPaste = false, hasStrokes = false): void {
    const modeChanged = mode !== this.mode;
    this.mode = mode;
    if (modeChanged) this.closeMenu();
    if (modeChanged || (mode === 'page' && !ready) || this.currentTool() !== this.styleTool) this.closeStyle();
    const s = this.state;
    const { penbar, pagebar, textbar } = this.els;
    this.select.classList.toggle('hidden', mode !== 'page');
    this.exit.classList.toggle('hidden', mode === 'page');
    this.selectAllPage.classList.toggle('hidden', mode !== 'page' || s.pageTool !== 'lasso');
    this.selectAllPen.classList.toggle('hidden', mode !== 'canvas' || s.focusTool !== 'lasso');
    this.selectAllPage.disabled = this.selectAllPen.disabled = !hasStrokes;
    this.paste.classList.toggle('hidden', !canPaste || mode === 'text' || (mode === 'page' && !ready));
    this.pasteWord.classList.toggle('hidden', !canPaste || mode !== 'text');
    this.deleteWord.disabled = !wordSelected;
    for (const b of this.wordButtons) b.disabled = !wordSelected;
    this.keyboard.classList.toggle('on', keyboardOpen);
    penbar.classList.toggle('hidden', mode !== 'canvas');
    textbar.classList.toggle('hidden', mode !== 'text');
    pagebar.classList.toggle('hidden', mode !== 'page' || !ready);
    for (const b of this.toolBtns) b.el.classList.toggle('on', b.on());
    this.history.undo.disabled = !canUndo;
    this.history.redo.disabled = !canRedo;
    // the button of the menu shows the tool of a new block until the block is put or another tool is picked
    const armed = mode === 'page' && (s.pageTool === 'newCanvas' || s.pageTool === 'newText') ? s.pageTool : null;
    this.menuButton.innerHTML = icon(armed ?? 'menu');
    this.menuButton.classList.toggle('on', armed !== null);
    for (const i of this.menuItems) {
      i.el.classList.toggle('hidden', i.tool !== null && mode !== 'page');
      i.el.classList.toggle('on', i.tool !== null && i.tool === armed);
    }
    this.renderStyle();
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
