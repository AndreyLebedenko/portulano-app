// "Выбор" tool outside focus (Р-6.10, М-4, М-6): selecting a block, its frame with
// 8 size handles, the context panel (Фокус, Копировать, Вырезать, Дублировать, Удалить — pictograms, their names in
// aria-label and title), moving and resizing with the
// pen. The model is changed once, at pen up, as one history step; during the drag
// the page is drawn with an override (pageView.ts), so the preview is not rebuilt
// while moving and is rebuilt after a resize is released. A text block has only
// the left/right handles: its width is set by the user, its height follows the
// content (a narrower block may get taller — refused at the page ceiling).

import type { InputPoint } from '../input/types';
import { deleteBlock, moveBlock, resizeBlock, resizeShiftsContent } from '../model/edits';
import type { CanvasEdit, History } from '../model/history';
import type { Block } from '../model/page';
import { canPlace } from '../model/growth';
import { moveRect, resizeRect, type Handle } from '../model/placement';
import { toWorld, type Camera, type Rect, type Vec } from '../view/camera';
import { placePanel, type Insets } from '../view/layout';
import { WIDTH_HANDLES, handlePoints, selectTarget } from '../view/selection';
import type { PenGesture, PenHost } from './penTools';
import { iconButton, type IconName } from './icons';
import { rectToScreen } from './render';

/** The pen must travel this far (screen px) before a drag starts: a tap never moves a block. */
export const MOVE_SLOP_PX = 4;
const SELECT_COLOR = '#2f7df6';
/** Side of the square handle drawn on a frame, screen px (the lasso frame uses the same). */
export const HANDLE_SIZE_PX = 12;

/** Commands of the selection panel that the clipboard carries out (clipboardController.ts). */
export interface SelectActions {
  copy(): void;
  cut(): void;
  duplicate(): void;
}

export interface SelectHost extends PenHost {
  canvasHistory(id: string): History<CanvasEdit> | undefined;
  /** A block was resized (its preview is stale). */
  resized(obj: Block): void;
  enterFocus(obj: Block): void;
  /** A block was deleted (drop its preview). */
  deleted(obj: Block): void;
}

/** Handle set of a block: all 8, or only the width handles of a text block. */
export const handlesOf = (o: Block): readonly Handle[] | undefined => (o.kind === 'text' ? WIDTH_HANDLES : undefined);

/** How the page draws a block being dragged: content shifted by `offset`, clipped to `rect` (page units). */
export interface DragOverride {
  obj: Block;
  rect: Rect;
  offset: Vec;
}

class BlockDrag implements PenGesture {
  private rect: Rect;
  private started = false;
  private readonly start: Rect;
  private readonly startPage: Vec;
  private readonly others: Rect[];

  constructor(
    private readonly tool: SelectTool,
    private readonly host: SelectHost,
    readonly obj: Block,
    private readonly handle: Handle | null,
    private readonly startScreen: Vec,
  ) {
    this.start = { ...obj.bounds };
    this.rect = this.start;
    this.startPage = toWorld(host.pageCam, startScreen);
    this.others = host.page.contentRects(obj);
  }

  get override(): DragOverride | null {
    if (!this.started) return null;
    const offset = this.handle ? { x: 0, y: 0 } : { x: this.rect.x - this.start.x, y: this.rect.y - this.start.y };
    return { obj: this.obj, rect: this.rect, offset };
  }

  move(points: InputPoint[]): void {
    const p = points[points.length - 1];
    if (!p) return;
    if (!this.started && Math.hypot(p.x - this.startScreen.x, p.y - this.startScreen.y) < MOVE_SLOP_PX) return;
    this.started = true;
    const w = toWorld(this.host.pageCam, p);
    const dx = w.x - this.startPage.x;
    const dy = w.y - this.startPage.y;
    this.rect = this.handle ? resizeRect(this.start, this.handle, dx, dy, this.others) : moveRect(this.start, dx, dy, this.others);
    if (this.obj.kind === 'text') this.rect = { ...this.rect, h: this.obj.heightFor(this.rect.w) };
    this.host.redrawMain();
  }

  up(): void {
    this.tool.endDrag();
    if (!this.started) return;
    const h = this.host;
    if (!this.handle) {
      h.record(moveBlock(this.obj, this.rect));
      return;
    }
    if (this.obj.broken && resizeShiftsContent(this.obj, this.rect)) {
      h.toast('Блок не прочитался: его левую и верхнюю границу менять нельзя');
      h.redrawMain();
      return;
    }
    if (this.obj.kind === 'text' && !canPlace(this.others, this.rect)) {
      h.toast(`Так нельзя: текст станет выше, а страница не больше ${h.ceilingText}`);
      h.redrawMain();
      return;
    }
    const cmd = resizeBlock(this.obj, this.rect, () => h.canvasHistory(this.obj.id));
    h.record(cmd);
    if (cmd) h.resized(this.obj);
  }

  cancel(): void {
    this.tool.endDrag();
    this.host.redrawMain();
  }

  drawActive(): void {}
}

export class SelectTool {
  private _selected: Block | null = null;
  private drag: BlockDrag | null = null;
  private barTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly host: SelectHost,
    private readonly bar: HTMLElement,
    actions?: SelectActions,
  ) {
    const mk = (label: string, name: IconName, onClick: () => void) => void bar.appendChild(iconButton(label, name, onClick));
    mk('Фокус', 'focus', () => {
      const o = this._selected;
      if (o) host.enterFocus(o);
    });
    if (actions) {
      mk('Копировать', 'copy', () => actions.copy());
      mk('Вырезать', 'cut', () => actions.cut());
      mk('Дублировать', 'duplicate', () => actions.duplicate());
    }
    mk('Удалить', 'delete', () => this.deleteSelected());
  }

  get selected(): Block | null {
    return this._selected;
  }

  get override(): DragOverride | null {
    return this.drag?.override ?? null;
  }

  select(obj: Block | null): void {
    if (obj === this._selected) return;
    this._selected = obj;
    this.host.redrawMain();
  }

  /** The panel lets touches through to the sheet for `ms` (a finger tap has just selected, a second one may follow). */
  holdBar(ms: number): void {
    this.bar.classList.add('passthrough');
    if (this.barTimer !== null) clearTimeout(this.barTimer);
    this.barTimer = setTimeout(() => this.bar.classList.remove('passthrough'), ms);
  }

  clear(): void {
    this.drag = null;
    this.select(null);
  }

  /** Drops a selection whose block is gone (deleted by undo). */
  validate(): void {
    if (this._selected?.deleted) this.clear();
  }

  endDrag(): void {
    this.drag = null;
  }

  /** Pen-down with the tool active: decides the target and returns the gesture. */
  down(p: InputPoint): PenGesture {
    const h = this.host;
    const sel = this._selected;
    const t = selectTarget(p, h.pageCam, sel?.bounds ?? null, (w) => h.page.hit(w), undefined, sel ? handlesOf(sel) : undefined);
    let obj: Block;
    let handle: Handle | null = null;
    switch (t.kind) {
      case 'empty':
        this.select(null);
        return { move() {}, up() {}, cancel() {}, drawActive() {} };
      case 'object':
        obj = t.obj;
        this.select(obj); // select and drag in one gesture
        break;
      case 'inside':
        obj = this._selected!;
        break;
      case 'handle':
        obj = this._selected!;
        handle = t.handle;
        break;
    }
    this.drag = new BlockDrag(this, h, obj, handle, p);
    return this.drag;
  }

  /** Deletes the selected block as one history step ("Удалить", and the second half of "Вырезать"). */
  deleteSelected(): void {
    const o = this._selected;
    if (!o) return;
    this.clear();
    this.host.record(deleteBlock(this.host.page, o));
    this.host.deleted(o);
  }

  /** Frame and handles of the selection, on the main layer (screen coordinates). */
  drawOverlay(ctx: CanvasRenderingContext2D, pageCam: Camera): void {
    const o = this._selected;
    if (!o) return;
    const r = rectToScreen(pageCam, this.override?.rect ?? o.bounds);
    ctx.save();
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 2;
    ctx.strokeRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2);
    const s = HANDLE_SIZE_PX;
    for (const hp of handlePoints(r, handlesOf(o))) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(hp.x - s / 2, hp.y - s / 2, s, s);
      ctx.strokeRect(hp.x - s / 2, hp.y - s / 2, s, s);
    }
    ctx.restore();
  }

  /** Context panel next to the selected block; hidden while dragging or without a selection. */
  layoutBar(pageCam: Camera, W: number, H: number, visible: boolean, insets: Insets): void {
    const o = this._selected;
    const show = visible && o !== null && this.override === null;
    this.bar.classList.toggle('hidden', !show);
    if (!show) return;
    placeNear(this.bar, rectToScreen(pageCam, o.bounds), W, H, insets);
  }
}

/** Places a floating panel next to `r` (screen), inside the area between the insets (view/layout.ts). */
export function placeNear(el: HTMLElement, r: Rect, W: number, H: number, insets: Insets): void {
  const p = placePanel(r, el.offsetWidth, el.offsetHeight, W, H, insets);
  el.style.left = `${Math.round(p.left)}px`;
  el.style.top = `${Math.round(p.top)}px`;
}
