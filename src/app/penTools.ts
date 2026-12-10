// Pen gestures: one object per pen-down, created by the active tool. Ink and the
// eraser (in focus and for annotations) live here; block selection is in
// selectTool.ts, the lasso in lassoTool.ts. Every finished gesture is recorded as
// ONE history step (a whole eraser touch, a whole drag).

import { t as words } from '../i18n';
import { ActiveStroke } from '../ink/activeStroke';
import { eraserHits, sampleSegment } from '../ink/geometry';
import { Tool, bboxIntersects, type InkPoint, type Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import { bboxToRect } from '../model/annotations';
import type { CanvasObject } from '../model/canvasObject';
import { strokesEdit } from '../model/edits';
import type { Command, StrokeLayer } from '../model/history';
import { ANNOTATIONS_KEY, type Block, type Page } from '../model/page';
import { toScreen, toWorld, type Camera, type Vec } from '../view/camera';
import { drawLiveStroke, strokeBounds } from './render';
import { ERASER_RADIUS_PX } from './scene';

/** What the gestures need from the app. */
export interface PenHost {
  readonly page: Page;
  readonly pageCam: Camera;
  /**
   * Records an applied edit as one undo step of the block `scope` (or of the
   * page) and saves it; redraws the page unless `redraw` is false.
   */
  record(cmd: Command | null, scope?: Block, redraw?: boolean): void;
  /** Content changed during a gesture (live eraser, drag): save and redraw, no history step yet. */
  changed(target: string): void;
  /** Draws a just-finished stroke of the focused block straight onto the main layer when possible. */
  drawFinished(b: CanvasObject, stroke: Stroke, cam: Camera): void;
  redrawMain(): void;
  toast(msg: string): void;
  /** Text shown when content would push the page past the ceiling. */
  readonly ceilingText: string;
}

export interface PenGesture {
  /** A command of the clipboard leaves it going: it keeps nothing from pen-down that a command could change. */
  readonly outlivesCommands?: boolean;
  move(points: InputPoint[], predicted: InputPoint[]): void;
  up(): void;
  /** Interrupted (focus change, page switch, undo): what was already applied is kept and recorded. */
  cancel(): void;
  /** Live feedback on the active layer (screen coordinates). */
  drawActive(ctx: CanvasRenderingContext2D): void;
}

/** A pen-down that was used up (new canvas, refused stroke): ignore until pen up. */
export const CONSUMED: PenGesture = { move() {}, up() {}, cancel() {}, drawActive() {} };

/**
 * A command of the clipboard that is about to work (clipboardController.ts) ends the gesture of the pen that
 * conflicts with it, as undo does (a lasso drag or the eraser records its step, a block drag is dropped). An
 * unfinished ink stroke goes on. Returns the gesture the pen still has.
 */
export function gestureAfterCommand(g: PenGesture | null): PenGesture | null {
  if (!g || g.outlivesCommands) return g;
  g.cancel();
  return null;
}

export type InkTarget = CanvasObject | 'annotations';

function layerOf(page: Page, t: InkTarget): StrokeLayer {
  return t === 'annotations' ? page.annotations : t;
}

const targetId = (t: InkTarget) => (t === 'annotations' ? ANNOTATIONS_KEY : t.id);

export function toLocal(cam: Camera, p: InputPoint): InkPoint {
  const l = toWorld(cam, p);
  const q: InkPoint = { x: l.x, y: l.y, pressure: p.pressure, t: p.t };
  if (p.tiltX !== undefined) q.tiltX = p.tiltX;
  if (p.tiltY !== undefined) q.tiltY = p.tiltY;
  return q;
}

export class InkGesture implements PenGesture {
  /** The stroke is added to what the layer holds at pen up, whatever was pasted or cut meanwhile. */
  readonly outlivesCommands = true;
  private readonly stroke: ActiveStroke;
  private readonly simulate: boolean;

  constructor(
    private readonly host: PenHost,
    private readonly target: InkTarget,
    private readonly cam: Camera,
    style: { color: number; widthPx: number },
    points: InputPoint[],
  ) {
    this.stroke = new ActiveStroke({ tool: Tool.Pen, ...style }, cam.scale);
    this.stroke.add(points.map((p) => toLocal(cam, p)));
    this.simulate = points[0]?.pointerType === 'mouse';
  }

  move(points: InputPoint[], predicted: InputPoint[]): void {
    this.stroke.add(points.map((p) => toLocal(this.cam, p)));
    this.stroke.predict(predicted.map((p) => toLocal(this.cam, p)));
  }

  up(): void {
    const stroke = this.stroke.finish();
    if (!stroke) return;
    const h = this.host;
    const t = this.target;
    if (t === 'annotations') {
      if (!h.page.canPlace(bboxToRect(strokeBounds(stroke)))) {
        h.toast(words.refuse.strokeNotSaved(h.ceilingText));
        return;
      }
      const before = h.page.annotations.strokes;
      h.page.annotations.add(stroke);
      h.record(strokesEdit(ANNOTATIONS_KEY, h.page.annotations, before, h.page.annotations.strokes));
      return;
    }
    const before = t.strokes;
    t.addStroke(stroke);
    h.record(strokesEdit(t.id, t, before, t.strokes), t, false);
    h.drawFinished(t, stroke, this.cam);
  }

  cancel(): void {} // the unfinished stroke is dropped

  drawActive(ctx: CanvasRenderingContext2D): void {
    // Not clipped to the block window: in focus the canvas covers the whole work area.
    ctx.save();
    const pts = this.stroke.renderPoints().map((p) => ({ ...p, ...toScreen(this.cam, p) }));
    drawLiveStroke(ctx, pts, this.stroke.style.widthPx, this.stroke.style.color, this.simulate);
    ctx.restore();
  }
}

/** Eraser: removes whole strokes it touches; the whole touch is one history step. */
export class EraseGesture implements PenGesture {
  private readonly layer: StrokeLayer;
  private readonly before: readonly Stroke[];
  private last: Vec | null = null;
  private screen: Vec | null = null;

  constructor(
    private readonly host: PenHost,
    private readonly target: InkTarget,
    private readonly cam: Camera,
    points: InputPoint[],
  ) {
    this.layer = layerOf(host.page, target);
    this.before = this.layer.strokes;
    this.erase(points);
  }

  private erase(points: InputPoint[]): void {
    const radius = ERASER_RADIUS_PX / this.cam.scale;
    let strokes: readonly Stroke[] = this.layer.strokes;
    const count = strokes.length;
    for (const sp of points) {
      const p = toWorld(this.cam, sp);
      const samples = this.last ? sampleSegment(this.last.x, this.last.y, p.x, p.y, radius) : [[p.x, p.y] as [number, number]];
      for (const [x, y] of samples) {
        const probe = { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius };
        strokes = strokes.filter((k) => !(bboxIntersects(strokeBounds(k), probe) && eraserHits(k, x, y, radius)));
      }
      this.last = p;
      this.screen = sp;
    }
    if (strokes.length !== count) {
      this.layer.setStrokes(strokes);
      this.host.changed(targetId(this.target));
    }
  }

  move(points: InputPoint[]): void {
    this.erase(points);
  }

  up(): void {
    const t = this.target;
    this.host.record(strokesEdit(targetId(t), this.layer, this.before, this.layer.strokes), t === 'annotations' ? undefined : t);
  }

  cancel(): void {
    this.up();
  }

  drawActive(ctx: CanvasRenderingContext2D): void {
    if (!this.screen) return;
    ctx.save();
    ctx.beginPath();
    ctx.arc(this.screen.x, this.screen.y, ERASER_RADIUS_PX, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(60,60,60,0.8)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
}
