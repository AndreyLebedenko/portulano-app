// Lasso in a focused canvas (Р-6.7, М-9) and on the page (step 10.4, Р-10.2: the strokes of the annotation
// layer only, never the content of blocks): the pen draws a closed outline (dashed
// while drawing); strokes with more than half of their points inside are selected,
// highlighted, framed by a dashed rectangle with the buttons "Копировать", "Вырезать",
// "Дублировать" (the clipboard, step 10.2), on the page "В новый canvas", and "Удалить" (pictograms, their names in
// aria-label and title). A pen-down inside the
// rectangle moves the selection (one history step per drag), on one of its four corner
// handles resizes it (step 1.3: free scaling about the opposite corner, one history step
// per drag), outside it starts a new lasso. Entering or leaving focus or changing the tool clears the
// selection. A tiny or a huge selection keeps a frame that can be seen and grabbed
// (view/lassoFrame.ts). What differs on the page: the steps go into the history of the page, and a drag that
// would push the page past its ceiling is taken back at pen up with a toast. "Выделить всё" (a button of the
// bottom panel, Cmd/Ctrl + A) selects every stroke of the sheet.
// A move or a resize counts from the strokes at pen-down, so anything else that works on the selection or the
// strokes must come after it has ended: the tool ends it itself (`settle`) before it changes the selection,
// deletes it or moves it into a canvas.

import {
  deleteSelected,
  lassoSelect,
  moveSelected,
  oppositeCorner,
  pointsBBox,
  resizeScales,
  scaleSelected,
  strokesBBox,
  type Corner,
  type ResizeShape,
  type Pt,
} from '../ink/lasso';
import { bboxIntersects, type Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import { AnnotationLayer } from '../model/annotations';
import type { CanvasObject } from '../model/canvasObject';
import { annotationsToCanvas, strokesEdit } from '../model/edits';
import { toScreen, toWorld, type Camera, type Rect } from '../view/camera';
import type { Insets } from '../view/layout';
import { iconButton, type IconName } from './icons';
import { LASSO_PAD_PX, MIN_FRAME_PX, frameTarget, lassoFrame, lassoHandles } from '../view/lassoFrame';
import type { PenGesture, PenHost } from './penTools';
import { strokeBounds, visibleLocal } from './render';
import { HANDLE_SIZE_PX, placeNear } from './selectTool';

const SELECT_COLOR = '#2f7df6';
/** Pen travel before a selection drag starts, screen px. */
const MOVE_SLOP_PX = 4;

/** What the lasso works on: the canvas in focus (local coordinates) or the annotation layer of the page (page coordinates). */
export type LassoSheet = CanvasObject | AnnotationLayer;

interface Selection {
  obj: LassoSheet;
  strokes: Set<Stroke>;
}

/** The block whose history takes the steps of the sheet; the annotation layer belongs to the history of the page. */
const scopeOf = (sheet: LassoSheet): CanvasObject | undefined => (sheet instanceof AnnotationLayer ? undefined : sheet);

/** Commands of the selection panel that the clipboard carries out (clipboardController.ts). */
export interface LassoActions {
  copy(): void;
  cut(): void;
  duplicate(): void;
  /** "В новый canvas" (shown for annotation strokes only). */
  toCanvas?(): void;
}

class LassoDraw implements PenGesture {
  private readonly local: Pt[] = [];
  private readonly screen: Pt[] = [];

  constructor(
    private readonly tool: LassoTool,
    private readonly obj: LassoSheet,
    private readonly cam: Camera,
    p: InputPoint,
  ) {
    this.add([p]);
  }

  private add(points: InputPoint[]): void {
    for (const p of points) {
      this.screen.push({ x: p.x, y: p.y });
      this.local.push(toWorld(this.cam, p));
    }
  }

  move(points: InputPoint[]): void {
    this.add(points);
  }

  up(): void {
    const picked = lassoSelect(this.obj.strokes, this.local);
    this.tool.set(picked.length > 0 ? { obj: this.obj, strokes: new Set(picked) } : null);
  }

  cancel(): void {}

  drawActive(ctx: CanvasRenderingContext2D): void {
    if (this.screen.length < 2) return;
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(this.screen[0]!.x, this.screen[0]!.y);
    for (const p of this.screen) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    ctx.restore();
  }
}

class LassoMove implements PenGesture {
  private readonly base: readonly Stroke[];
  private readonly picked: Set<Stroke>;
  private readonly start: Pt;
  private started = false;
  /** Ended (pen up, or a command in the middle of the drag): the pen does nothing more. */
  private done = false;

  constructor(
    private readonly tool: LassoTool,
    private readonly host: PenHost,
    private readonly sel: Selection,
    private readonly cam: Camera,
    private readonly startScreen: Pt,
  ) {
    this.base = sel.obj.strokes;
    this.picked = new Set(sel.strokes);
    this.start = toWorld(cam, startScreen);
  }

  move(points: InputPoint[]): void {
    const p = points[points.length - 1];
    if (!p || this.done) return;
    if (!this.started && Math.hypot(p.x - this.startScreen.x, p.y - this.startScreen.y) < MOVE_SLOP_PX) return;
    this.started = true;
    const w = toWorld(this.cam, p);
    const dx = w.x - this.start.x;
    const dy = w.y - this.start.y;
    // Always from the strokes at pen-down: no float drift over many move events.
    const r = moveSelected(this.base, this.picked, dx, dy);
    const obj = this.sel.obj;
    const outlines = obj.outlines;
    this.base.forEach((s, i) => {
      const t = r.strokes[i]!;
      const o = t !== s ? outlines.peek(s) : undefined;
      if (o && !outlines.has(t)) {
        const shifted = new Float64Array(o.length);
        for (let k = 0; k < o.length; k += 2) {
          shifted[k] = o[k]! + dx;
          shifted[k + 1] = o[k + 1]! + dy;
        }
        outlines.put(t, shifted);
      }
    });
    obj.setStrokes(r.strokes);
    this.sel.strokes = new Set(r.moved);
    this.host.changed(obj.id);
    this.tool.changed();
  }

  up(): void {
    if (this.done) return;
    this.done = true;
    if (this.started) this.tool.endDrag(this.sel, this.base, this.picked);
  }

  cancel(): void {
    this.up();
  }

  drawActive(): void {}
}

/** Resizing the selection with a corner handle: the strokes at pen-down scaled about the opposite corner, live; one history step at pen up. */
class LassoResize implements PenGesture {
  private readonly base: readonly Stroke[];
  private readonly picked: Set<Stroke>;
  private readonly anchor: Pt;
  private readonly shape: ResizeShape;
  private started = false;
  private done = false;

  constructor(
    private readonly tool: LassoTool,
    private readonly host: PenHost,
    private readonly sel: Selection,
    handle: Corner,
    cam: Camera,
    private readonly startScreen: Pt,
  ) {
    this.base = sel.obj.strokes;
    this.picked = new Set(sel.strokes);
    const box = strokesBBox(this.picked)!;
    this.anchor = oppositeCorner(handle, box);
    this.shape = { handle, box, points: pointsBBox(this.picked)!, scale: cam.scale, minBasePx: MIN_FRAME_PX };
  }

  move(points: InputPoint[]): void {
    const p = points[points.length - 1];
    if (!p || this.done) return;
    if (!this.started && Math.hypot(p.x - this.startScreen.x, p.y - this.startScreen.y) < MOVE_SLOP_PX) return;
    this.started = true;
    const { sx, sy } = resizeScales(this.shape, p.x - this.startScreen.x, p.y - this.startScreen.y);
    // Always from the strokes at pen-down: no float drift over many move events.
    const r = scaleSelected(this.base, this.picked, this.anchor.x, this.anchor.y, sx, sy);
    if (!r.scaled.every((s) => Number.isFinite(s.width) && s.width > 0 && s.quantStep > 0 && Number.isFinite(s.quantStep))) return;
    const obj = this.sel.obj;
    obj.setStrokes(r.strokes);
    this.sel.strokes = new Set(r.scaled);
    this.host.changed(obj.id);
    this.tool.changed();
  }

  up(): void {
    if (this.done) return;
    this.done = true;
    if (this.started) this.tool.endDrag(this.sel, this.base, this.picked);
  }

  cancel(): void {
    this.up();
  }

  drawActive(): void {}
}

export class LassoTool {
  private sel: Selection | null = null;
  /** The last move or resize begun; it ignores everything once it has ended. */
  private drag: PenGesture | null = null;
  private readonly toCanvasButton: HTMLButtonElement | null = null;

  /** `work`: the work area of focus on the screen (the frame of a selection is kept inside it); without it the frame is the true one. */
  constructor(
    private readonly host: PenHost,
    private readonly bar: HTMLElement,
    actions?: LassoActions,
    private readonly work?: () => Rect,
  ) {
    const mk = (label: string, name: IconName, onClick: () => void) => {
      const b = iconButton(label, name, onClick);
      bar.appendChild(b);
      return b;
    };
    if (actions) {
      mk('Копировать', 'copy', () => actions.copy());
      mk('Вырезать', 'cut', () => actions.cut());
      mk('Дублировать', 'duplicate', () => actions.duplicate());
      if (actions.toCanvas) this.toCanvasButton = mk('В новый canvas', 'toCanvas', () => actions.toCanvas?.());
    }
    mk('Удалить', 'delete', () => this.deleteSelected());
  }

  get active(): boolean {
    return this.sel !== null;
  }

  /** The selected strokes of the sheet, in its order; null when nothing is selected. */
  get selection(): { obj: LassoSheet; strokes: Stroke[] } | null {
    const s = this.sel;
    if (!s) return null;
    const strokes = s.obj.strokes.filter((k) => s.strokes.has(k));
    return strokes.length > 0 ? { obj: s.obj, strokes } : null;
  }

  /** Selects these strokes of the sheet (pasted ones, or all of them). */
  select(obj: LassoSheet, strokes: Iterable<Stroke>): void {
    const set = new Set(strokes);
    this.set(set.size > 0 ? { obj, strokes: set } : null);
  }

  /** Ends a move or a resize still going on, as at pen up (its own history step); the pen does nothing more. */
  settle(): void {
    const d = this.drag;
    this.drag = null;
    d?.up();
  }

  set(sel: Selection | null): void {
    this.settle();
    this.sel = sel;
    this.changed();
  }

  clear(): void {
    if (this.sel) this.set(null);
  }

  changed(): void {
    this.host.redrawMain();
  }

  /** Selection rectangle, screen px (`cam`: local → screen of the focused block): the true one, or a frame that is seen and can be grabbed. */
  private screenRect(cam: Camera): Rect | null {
    const b = this.sel && strokesBBox(this.sel.strokes);
    if (!b) return null;
    const a = toScreen(cam, { x: b.minX, y: b.minY });
    const c = toScreen(cam, { x: b.maxX, y: b.maxY });
    const r = { x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y };
    return lassoFrame(r, this.work?.() ?? { x: -Infinity, y: -Infinity, w: Infinity, h: Infinity });
  }

  /** Pen-down with the lasso tool on the sheet `obj`; `cam` is its coordinates → screen. */
  down(p: InputPoint, obj: LassoSheet, cam: Camera): PenGesture {
    const r = this.sel?.obj === obj ? this.screenRect(cam) : null;
    if (this.sel && r) {
      const t = frameTarget(p, r);
      this.settle();
      if (t.kind === 'handle') return (this.drag = new LassoResize(this, this.host, this.sel, t.handle, cam, p));
      if (t.kind === 'inside') return (this.drag = new LassoMove(this, this.host, this.sel, cam, p));
    }
    this.clear();
    return new LassoDraw(this, obj, cam, p);
  }

  /**
   * The end of a drag that moved or resized the selection: one history step from `base` (the strokes at pen-down).
   * Annotations that would push the page past the ceiling are put back as they were, with a toast.
   */
  endDrag(sel: Selection, base: readonly Stroke[], picked: Set<Stroke>): void {
    const sheet = sel.obj;
    const h = this.host;
    if (sheet instanceof AnnotationLayer && !h.page.canAnnotate(sheet.strokes)) {
      sheet.setStrokes(base);
      sel.strokes = picked;
      h.changed(sheet.id);
      h.toast(`Так нельзя: страница не больше ${h.ceilingText}`);
      this.changed();
      return;
    }
    h.record(strokesEdit(sheet.id, sheet, base, sheet.strokes), scopeOf(sheet));
  }

  /**
   * "В новый canvas": the selected annotation strokes move into a new canvas around them, ONE step of the page
   * (model/edits.ts). Returns the new block; null when nothing moved (a toast at the ceiling of the page).
   */
  toNewCanvas(): CanvasObject | null {
    this.settle();
    const s = this.selection;
    if (!s || !(s.obj instanceof AnnotationLayer)) return null;
    const res = annotationsToCanvas(this.host.page, new Set(s.strokes));
    if (!res) {
      this.host.toast(`Здесь нельзя: страница не больше ${this.host.ceilingText}`);
      return null;
    }
    this.set(null);
    this.host.record(res.cmd);
    return res.obj;
  }

  /** Deletes the selected strokes as one history step ("Удалить", and the second half of "Вырезать"). */
  deleteSelected(): void {
    this.settle();
    const s = this.sel;
    if (!s) return;
    const before = s.obj.strokes;
    s.obj.setStrokes(deleteSelected(before, s.strokes));
    this.set(null);
    this.host.record(strokesEdit(s.obj.id, s.obj, before, s.obj.strokes), scopeOf(s.obj));
  }

  /** Highlight of the selected strokes and the dashed rectangle (main layer, after the page). */
  drawOverlay(ctx: CanvasRenderingContext2D, cam: Camera, clip: Rect): void {
    const s = this.sel;
    const r = this.screenRect(cam);
    if (!s || !r) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    ctx.strokeStyle = 'rgba(47, 125, 246, 0.55)';
    ctx.lineWidth = 3;
    const seen = visibleLocal(cam, clip); // "Выделить всё" takes strokes far off the screen: no outlines for them
    for (const k of s.strokes) {
      if (!bboxIntersects(strokeBounds(k), seen)) continue;
      const o = s.obj.outlines.get(k);
      const n = o.length / 2;
      if (n < 2) continue;
      ctx.beginPath();
      ctx.moveTo(o[0]! * cam.scale + cam.x, o[1]! * cam.scale + cam.y);
      for (let i = 1; i < n; i++) ctx.lineTo(o[i * 2]! * cam.scale + cam.x, o[i * 2 + 1]! * cam.scale + cam.y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(r.x - LASSO_PAD_PX / 2, r.y - LASSO_PAD_PX / 2, r.w + LASSO_PAD_PX, r.h + LASSO_PAD_PX);
    ctx.restore();
    // Corner handles: the same square as on a block (selectTool.ts).
    ctx.save();
    ctx.strokeStyle = SELECT_COLOR;
    ctx.lineWidth = 2;
    const hs = HANDLE_SIZE_PX;
    for (const h of lassoHandles(r)) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
      ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
    }
    ctx.restore();
  }

  layoutBar(cam: Camera, W: number, H: number, visible: boolean, insets: Insets): void {
    const r = visible ? this.screenRect(cam) : null;
    this.bar.classList.toggle('hidden', !r);
    this.toCanvasButton?.classList.toggle('hidden', !(this.sel?.obj instanceof AnnotationLayer)); // before the panel is measured
    if (r) placeNear(this.bar, r, W, H, insets);
  }
}
