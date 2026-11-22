// Tool panels. In focus: the full pen panel (pen, eraser, 3 widths, 4 colours).
// Outside focus: the page toolbar (Р-6.10, Р-5.5): quick pen, eraser, new canvas,
// plus width and colour for annotations. The two have separate state.

import { crumbLabel, type Crumb, type Breadcrumbs } from '../view/breadcrumbs';
import { COLORS, WIDTHS_PX, colorHex } from './scene';

export type FocusTool = 'pen' | 'eraser';
export type PageTool = 'quickPen' | 'eraser' | 'newCanvas';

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

export class Toolbars {
  private readonly penBtns: Btn[];
  private readonly pageBtns: Btn[];

  constructor(
    readonly state: ToolState,
    private readonly penbar: HTMLElement,
    private readonly pagebar: HTMLElement,
    changed: () => void,
  ) {
    const s = state;
    this.penBtns = makeBar(
      penbar,
      [
        { label: 'Перо', on: () => s.focusTool === 'pen', pick: () => (s.focusTool = 'pen') },
        { label: 'Ластик', on: () => s.focusTool === 'eraser', pick: () => (s.focusTool = 'eraser') },
      ],
      { get: () => s.focusWidth, set: (w) => ((s.focusWidth = w), (s.focusTool = 'pen')) },
      { get: () => s.focusColor, set: (c) => ((s.focusColor = c), (s.focusTool = 'pen')) },
      changed,
    );
    this.pageBtns = makeBar(
      pagebar,
      [
        { label: 'Быстрое перо', on: () => s.pageTool === 'quickPen', pick: () => (s.pageTool = 'quickPen') },
        { label: 'Ластик', on: () => s.pageTool === 'eraser', pick: () => (s.pageTool = 'eraser') },
        { label: 'Новый canvas', on: () => s.pageTool === 'newCanvas', pick: () => (s.pageTool = 'newCanvas') },
      ],
      { get: () => s.annWidth, set: (w) => ((s.annWidth = w), (s.pageTool = 'quickPen')) },
      { get: () => s.annColor, set: (c) => ((s.annColor = c), (s.pageTool = 'quickPen')) },
      changed,
    );
  }

  update(inFocus: boolean, ready: boolean): void {
    this.penbar.classList.toggle('hidden', !inFocus);
    this.pagebar.classList.toggle('hidden', inFocus || !ready);
    for (const b of [...this.penBtns, ...this.pageBtns]) b.el.classList.toggle('on', b.on());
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
