// Text focus (Р-6.6, Р-5.4, М-12): pen input in the handwriting zone, the pause
// that turns the zone strokes into a word, normalization and appending the word to
// the end of the flow as one step of the block's history. The pen outside the zone
// does nothing in step 3.1 (cursor — step 3.2). Camera and framing are pure
// functions in view/layout.ts; drawing is in textFocusView.ts.

import { ActiveStroke } from '../ink/activeStroke';
import { Tool, type Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import { appendWord } from '../model/edits';
import { normalizeWord } from '../model/inkNormalize';
import type { TextObject } from '../model/textObject';
import { WordPause } from '../model/wordPause';
import { rectContains, type Camera, type Rect, type Vec } from '../view/camera';
import { ZONE_BASELINE, ZONE_X_HEIGHT } from '../view/layout';
import { CONSUMED, toLocal, type PenGesture, type PenHost } from './penTools';
import { drawLiveStroke, rectToScreen } from './render';
import { COLORS } from './scene';
import { drawInputZone } from './textFocusView';

/** Pen in the zone: colour and width (screen px; normalization scales it with the word). */
export const ZONE_PEN = { color: COLORS[0], widthPx: 5 } as const;

/** One stroke in the zone; at pen up it joins the word being written. */
class ZoneStroke implements PenGesture {
  private readonly stroke = new ActiveStroke({ tool: Tool.Pen, ...ZONE_PEN }, 1);
  private readonly simulate: boolean;

  constructor(
    private readonly pause: WordPause,
    private readonly host: PenHost,
    private readonly cam: Camera,
    points: InputPoint[],
  ) {
    this.pause.penDown();
    this.simulate = points[0]?.pointerType === 'mouse';
    this.stroke.add(points.map((p) => toLocal(cam, p)));
  }

  move(points: InputPoint[], predicted: InputPoint[]): void {
    this.stroke.add(points.map((p) => toLocal(this.cam, p)));
    this.stroke.predict(predicted.map((p) => toLocal(this.cam, p)));
  }

  up(): void {
    this.pause.penUp(this.stroke.finish());
    this.host.redrawMain();
  }

  cancel(): void {
    this.up(); // what was drawn stays in the word
  }

  drawActive(ctx: CanvasRenderingContext2D): void {
    const c = this.cam;
    const pts = this.stroke.renderPoints().map((p) => ({ ...p, x: p.x + c.x, y: p.y + c.y }));
    drawLiveStroke(ctx, pts, ZONE_PEN.widthPx, ZONE_PEN.color, this.simulate);
  }
}

export class TextFocus {
  private obj: TextObject | null = null;
  private readonly pause: WordPause;

  /**
   * `zone`: the zone's current screen rectangle; `wordAdded`: the block grew (the
   * app scrolls its end into view).
   */
  constructor(
    private readonly host: PenHost,
    private readonly zone: () => Rect,
    private readonly wordAdded: (obj: TextObject) => void,
    pause?: (onWord: (strokes: Stroke[]) => void) => WordPause,
  ) {
    const onWord = (s: Stroke[]) => this.commit(s);
    this.pause = pause ? pause(onWord) : new WordPause(onWord);
  }

  get block(): TextObject | null {
    return this.obj;
  }

  /** Strokes written in the zone that are not a word yet. */
  get pending(): readonly Stroke[] {
    return this.pause.strokes;
  }

  enter(obj: TextObject): void {
    this.pause.discard();
    this.obj = obj;
  }

  /**
   * Leaving focus or the page (session switch): a word still in the zone is inserted
   * first (one step of the block, saved by the caller's session); a refused word gets a toast.
   */
  exit(): void {
    this.pause.flush();
    this.obj = null;
  }

  /** Ends the word in the zone now (before undo/redo). */
  flush(): void {
    this.pause.flush();
  }

  /** Pen-down in text focus: a zone stroke, or null (outside the zone the pen does nothing). */
  down(points: InputPoint[]): PenGesture | null {
    const first = points[0];
    const z = this.zone();
    if (!this.obj || !first || !rectContains(z, first)) return null;
    if (this.obj.broken) {
      this.host.toast('Блок не прочитался и открыт только для просмотра');
      return CONSUMED;
    }
    return new ZoneStroke(this.pause, this.host, { x: z.x, y: z.y, scale: 1 }, points);
  }

  /** Does a double-tap at screen point `p` leave focus (outside the block and outside the zone)? */
  exitsOnDoubleTap(p: Vec, pageCam: Camera): boolean {
    return this.obj !== null && !rectContains(rectToScreen(pageCam, this.obj.bounds), p) && !rectContains(this.zone(), p);
  }

  private commit(strokes: Stroke[]): void {
    const obj = this.obj;
    const n = normalizeWord(strokes, { baseline: ZONE_BASELINE, xHeight: ZONE_X_HEIGHT });
    this.host.redrawMain();
    if (!obj || !n) return;
    const cmd = appendWord(this.host.page, obj, n.glyph);
    if (!cmd) {
      this.host.toast(`Слово не вставлено: страница не больше ${this.host.ceilingText}`);
      return;
    }
    this.host.record(cmd, obj);
    this.wordAdded(obj);
  }

  draw(ctx: CanvasRenderingContext2D, mix: number): void {
    if (this.obj) drawInputZone(ctx, this.zone(), this.pause.strokes, mix);
  }
}
