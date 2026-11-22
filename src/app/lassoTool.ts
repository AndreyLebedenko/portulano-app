// Lasso in a focused canvas (Р-6.7, М-9): the pen draws a closed outline (dashed
// while drawing); strokes with more than half of their points inside are selected,
// highlighted, framed by a dashed rectangle with a "Удалить" button. A pen-down
// inside the rectangle moves the selection (one history step per drag), outside it
// starts a new lasso. Leaving focus or changing the tool clears the selection.

import { deleteSelected, lassoSelect, moveSelected, strokesBBox, type Pt } from '../ink/lasso';
import type { Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import type { CanvasObject } from '../model/canvasObject';
import { strokesEdit } from '../model/edits';
import { rectContains, toScreen, toWorld, type Camera, type Rect } from '../view/camera';
import type { Insets } from '../view/layout';
import type { PenGesture, PenHost } from './penTools';
import { placeNear } from './selectTool';

const SELECT_COLOR = '#2f7df6';
/** Extra room around the selection rectangle that still counts as "inside", screen px. */
const RECT_PAD_PX = 8;
/** Pen travel before a selection drag starts, screen px. */
const MOVE_SLOP_PX = 4;

interface Selection {
  obj: CanvasObject;
  strokes: Set<Stroke>;
}

class LassoDraw implements PenGesture {
  private readonly local: Pt[] = [];
  private readonly screen: Pt[] = [];

  constructor(
    private readonly tool: LassoTool,
    private readonly obj: CanvasObject,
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
    if (!p) return;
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
    if (!this.started) return;
    const obj = this.sel.obj;
    this.host.record(strokesEdit(obj.id, obj, this.base, obj.strokes), obj);
  }

  cancel(): void {
    this.up();
  }

  drawActive(): void {}
}

export class LassoTool {
  private sel: Selection | null = null;

  constructor(
    private readonly host: PenHost,
    private readonly bar: HTMLElement,
  ) {
    const b = document.createElement('button');
    b.textContent = 'Удалить';
    b.addEventListener('click', () => this.deleteSelection());
    bar.appendChild(b);
  }

  get active(): boolean {
    return this.sel !== null;
  }

  set(sel: Selection | null): void {
    this.sel = sel;
    this.changed();
  }

  clear(): void {
    if (this.sel) this.set(null);
  }

  changed(): void {
    this.host.redrawMain();
  }

  /** Selection rectangle, screen px (`cam`: local → screen of the focused block). */
  private screenRect(cam: Camera): Rect | null {
    const b = this.sel && strokesBBox(this.sel.strokes);
    if (!b) return null;
    const a = toScreen(cam, { x: b.minX, y: b.minY });
    const c = toScreen(cam, { x: b.maxX, y: b.maxY });
    return { x: a.x, y: a.y, w: c.x - a.x, h: c.y - a.y };
  }

  /** Pen-down in the focused block `obj` with the lasso tool. */
  down(p: InputPoint, obj: CanvasObject, cam: Camera): PenGesture {
    const r = this.sel?.obj === obj ? this.screenRect(cam) : null;
    if (this.sel && r && rectContains({ x: r.x - RECT_PAD_PX, y: r.y - RECT_PAD_PX, w: r.w + 2 * RECT_PAD_PX, h: r.h + 2 * RECT_PAD_PX }, p)) {
      return new LassoMove(this, this.host, this.sel, cam, p);
    }
    this.clear();
    return new LassoDraw(this, obj, cam, p);
  }

  private deleteSelection(): void {
    const s = this.sel;
    if (!s) return;
    const before = s.obj.strokes;
    s.obj.setStrokes(deleteSelected(before, s.strokes));
    this.set(null);
    this.host.record(strokesEdit(s.obj.id, s.obj, before, s.obj.strokes), s.obj);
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
    for (const k of s.strokes) {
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
    ctx.strokeRect(r.x - RECT_PAD_PX / 2, r.y - RECT_PAD_PX / 2, r.w + RECT_PAD_PX, r.h + RECT_PAD_PX);
    ctx.restore();
  }

  layoutBar(cam: Camera, W: number, H: number, visible: boolean, insets: Insets): void {
    const r = visible ? this.screenRect(cam) : null;
    this.bar.classList.toggle('hidden', !r);
    if (r) placeNear(this.bar, r, W, H, insets);
  }
}
