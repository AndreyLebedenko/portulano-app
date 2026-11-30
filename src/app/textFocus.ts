// Text focus (Р-6.6, Р-5.4, М-12): pen input in the handwriting zone, the pause (or a
// space dash) that ends a pass, its split into words (model/wordSplit.ts), their
// normalization and putting them into the flow as ONE step of the block's history: at
// the cursor, or in place of the selected word. A pen TAP on the block moves the cursor or selects a word (step
// 3.2; the hit rule is pure, model/textCursor.ts); with a handwritten word selected the zone
// shows it large as a sample and a pass of dashes only cuts it (step 3.4); the pen elsewhere outside the
// zone does nothing. Words typed with the keyboard (step 3.5, textTyping.ts) go to the same cursor; while
// the on-screen keyboard is open the zone is hidden. Camera and framing are pure functions in view/layout.ts;
// drawing is in textFocusView.ts.

import { ActiveStroke } from '../ink/activeStroke';
import { Tool, type Stroke } from '../ink/stroke';
import type { InputPoint } from '../input/types';
import { FlowEdit, deleteWord, insertWords, replaceWithWords, splitWord } from '../model/edits';
import type { Command } from '../model/history';
import { normalizeWord, type ZoneMetrics } from '../model/inkNormalize';
import { cursorSpot, flowRight, startsWrappedLine, tapTarget, wordRect, type Cursor } from '../model/textCursor';
import { LINE_HEIGHT, type InkGlyph } from '../model/textFlow';
import type { TextObject } from '../model/textObject';
import { WordPause, WORD_PAUSE_MS } from '../model/wordPause';
import { cutsFromDashes, sampleStrokes } from '../model/wordSample';
import { isSpaceDash, splitGlyph, splitWords } from '../model/wordSplit';
import { rectContains, type Camera, type Rect, type Vec } from '../view/camera';
import { ZONE_BASELINE, ZONE_X_HEIGHT } from '../view/layout';
import { CONSUMED, toLocal, type PenGesture, type PenHost } from './penTools';
import { OutlineCache, drawLiveStroke, rectToScreen } from './render';
import { COLORS } from './scene';
import { DASH_ALPHA, drawCursor, drawDraftMark, drawInputZone, drawWordSelection, type ZoneSample } from './textFocusView';
import { Typing } from './textTyping';

/** Guides of the zone for normalization and for telling the space dash from ink. */
const ZONE: ZoneMetrics = { baseline: ZONE_BASELINE, xHeight: ZONE_X_HEIGHT };

/** Pen in the zone: colour and width (screen px; normalization scales it with the word). */
export const ZONE_PEN = { color: COLORS[0], widthPx: 5 } as const;

/** A pen touch on the block that moves farther than this (screen px) is not a tap; nothing is drawn either way. */
export const PEN_TAP_SLOP_PX = 8;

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
    const local = this.stroke.renderPoints();
    const pts = local.map((p) => ({ ...p, x: p.x + c.x, y: p.y + c.y }));
    // A stroke that already is a space dash is shown faint: it will not be ink.
    const dash = isSpaceDash({ tool: Tool.Pen, ...ZONE_PEN, width: ZONE_PEN.widthPx, quantStep: 1, points: [...local] }, ZONE);
    ctx.save();
    if (dash) ctx.globalAlpha *= DASH_ALPHA;
    drawLiveStroke(ctx, pts, ZONE_PEN.widthPx, ZONE_PEN.color, this.simulate);
    ctx.restore();
  }
}

/** A pen touch on the block: a tap when it did not move noticeably (then `onTap` runs at pen up). */
class TapGesture implements PenGesture {
  private moved = 0;

  constructor(
    private readonly start: Vec,
    private readonly onTap: (p: Vec) => void,
  ) {}

  move(points: InputPoint[]): void {
    for (const p of points) this.moved = Math.max(this.moved, Math.hypot(p.x - this.start.x, p.y - this.start.y));
  }

  up(): void {
    if (this.moved <= PEN_TAP_SLOP_PX) this.onTap(this.start);
  }

  cancel(): void {}

  drawActive(): void {}
}

export class TextFocus {
  private obj: TextObject | null = null;
  private readonly pause: WordPause;
  /** Gap where the next word goes (state of the focus, not data: neither saved nor in the history). */
  private cursor: Cursor = { index: 0, lineStart: false };
  /** Selected word (index) or null; the cursor is not shown while a word is selected. Every change but the clipboard's own (`pasted`) makes the selection the author's. */
  private _selected: number | null = null;
  /** The selection was put by the clipboard (a pasted or duplicated word), not chosen by the author (step 10.3). */
  private bufferSelected = false;
  /** Sample of the selected handwritten word in the zone (derived: see `sample`). */
  private sampleCache: { glyph: InkGlyph; w: number; strokes: Stroke[]; outlines: OutlineCache } | null = null;
  /** The word being typed with the keyboard (a draft of the block until it is finished). */
  private readonly typing: Typing;
  /** The on-screen keyboard is open: the zone is hidden and takes no pen strokes. */
  private zoneHidden = false;

  /**
   * `zone`: the zone's current screen rectangle; `wordAdded`: the block changed — the
   * app scrolls the cursor's line (page coordinates) into view; `stateChanged`: the
   * selection changed (the "Удалить слово" button).
   */
  constructor(
    private readonly host: PenHost,
    private readonly zone: () => Rect,
    private readonly wordAdded: (obj: TextObject, cursorLine: Rect) => void,
    private readonly stateChanged: () => void = () => {},
    pause?: (onWord: (strokes: Stroke[]) => void) => WordPause,
  ) {
    const onWord = (s: Stroke[]) => this.commit(s);
    this.pause = pause ? pause(onWord) : new WordPause(onWord, undefined, WORD_PAUSE_MS, (s) => isSpaceDash(s, ZONE));
    this.typing = new Typing({
      block: () => this.obj,
      page: () => this.host.page,
      cursor: () => this.cursorIndex,
      selected: () => this.selectedIndex,
      moveTo: (index) => {
        this.selected = null;
        this.cursor = { index, lineStart: false };
      },
      endInk: () => this.pause.flush(),
      record: (cmd, obj) => this.host.record(cmd, obj),
      toast: (m) => this.host.toast(m),
      ceilingText: () => this.host.ceilingText,
      changed: () => this.typedChanged(),
    });
  }

  private get selected(): number | null {
    return this._selected;
  }

  private set selected(v: number | null) {
    this._selected = v;
    this.bufferSelected = false;
  }

  get block(): TextObject | null {
    return this.obj;
  }

  /** Strokes written in the zone that are not a word yet. */
  get pending(): readonly Stroke[] {
    return this.pause.strokes;
  }

  /** Gap of the cursor, clamped into the flow. */
  get cursorIndex(): number {
    return Math.min(this.cursor.index, this.obj?.items.length ?? 0);
  }

  /**
   * Gap of the cursor in the flow as it is drawn: after the word being typed (once it has letters),
   * otherwise the committed gap.
   */
  private get displayCursor(): { index: number; lineStart: boolean } {
    const d = this.typing.draft;
    if (d && d.text !== '') return { index: d.index + 1, lineStart: false };
    return { index: this.cursorIndex, lineStart: this.cursor.lineStart };
  }

  /** Where the cursor is drawn (block coordinates: x, line index), or null outside a text block. */
  get cursorPlace(): { x: number; line: number } | null {
    const o = this.obj;
    return o ? cursorSpot(o.layout, o.widthsOf(), this.displayCursor) : null;
  }

  /** Text of the word being typed ('' when none): the keyboard field mirrors it. */
  get typedText(): string {
    return this.typing.text;
  }

  /** The zone is hidden (the on-screen keyboard is open). */
  get zoneIsHidden(): boolean {
    return this.zoneHidden;
  }

  /** The selected word, or null. */
  get selectedIndex(): number | null {
    const o = this.obj;
    return o && this.selected !== null && this.selected < o.items.length ? this.selected : null;
  }

  /**
   * Is the selected word selected by the clipboard (it was just pasted or duplicated) and not by the author's tap?
   * Then the next "Вставить" goes after it instead of replacing it. Any other action on the selection (a tap, writing,
   * typing, deleting, undo, redo, a new focus) makes it the author's.
   */
  get selectedByBuffer(): boolean {
    return this.selectedIndex !== null && this.bufferSelected;
  }

  /**
   * The ink of the selected handwritten word in zone coordinates, shown faint as a sample (step 3.4);
   * empty when no word, or a typed one, is selected. Not part of `pending`, never saved: it exists only
   * while the selection does.
   */
  get sample(): readonly Stroke[] {
    return this.currentSample()?.strokes ?? [];
  }

  private currentSample(): ZoneSample | null {
    const obj = this.obj;
    const i = this.selectedIndex;
    const item = obj && i !== null ? obj.items[i] : undefined;
    if (!item || item.type !== 'ink') return (this.sampleCache = null);
    const w = this.zone().w;
    if (!this.sampleCache || this.sampleCache.glyph !== item || this.sampleCache.w !== w) {
      this.sampleCache = { glyph: item, w, strokes: sampleStrokes(item, ZONE, w), outlines: new OutlineCache() };
    }
    return this.sampleCache;
  }

  enter(obj: TextObject): void {
    this.pause.discard();
    this.typing.discard();
    this.zoneHidden = false;
    this.obj = obj;
    this.selected = null;
    this.cursor = { index: obj.items.length, lineStart: false }; // at the end of the flow
    this.stateChanged();
  }

  /**
   * Leaving focus or the page (session switch): a word still in the zone is inserted
   * first (one step of the block, saved by the caller's session); a refused word gets a toast.
   */
  exit(): void {
    this.pause.flush();
    this.typing.finish();
    this.obj = null;
    this.selected = null;
    this.stateChanged();
  }

  /** Ends the word in the zone and the word being typed now (before undo/redo). */
  flush(): void {
    this.pause.flush();
    this.typing.finish();
  }

  /**
   * The keyboard field holds `raw` now (the whole value, see Typing.set): finished words go into
   * the flow one step each, the rest is the word being typed. `composing`: an input method is still building it.
   */
  type(raw: string, composing = false): void {
    this.typing.set(raw, composing);
  }

  /** Backspace with the field empty: deletes the selected or the handwritten word before the cursor, or reopens the typed one. */
  typeBackspace(): void {
    this.typing.backspace();
  }

  /** Ends the word being typed (closing the keyboard): one step of the history. */
  finishTyping(): void {
    this.typing.finish();
  }

  /**
   * The zone goes away while the on-screen keyboard is open and comes back after. A handwritten
   * pass still in it ends first (it is inserted), so nothing written is left hanging.
   */
  setZoneHidden(hidden: boolean): void {
    if (hidden === this.zoneHidden) return;
    if (hidden) this.pause.flush();
    this.zoneHidden = hidden;
    this.host.redrawMain();
    this.stateChanged();
  }

  /** Scrolls the line of the cursor into view (the keyboard opened, the block grew). */
  revealCursor(): void {
    const o = this.obj;
    if (o && !o.broken) this.wordAdded(o, this.cursorLineRect(o));
  }

  private typedChanged(): void {
    this.host.redrawMain();
    this.stateChanged();
    this.revealCursor();
  }

  /**
   * After an undo/redo step (the app passes the command the history returned, null when
   * there was nothing to undo): the selection goes; the cursor moves to the place of the
   * undone/redone flow edit (after the restored word, or where the removed one was);
   * for anything else it stays, kept inside the flow. Returns `cmd`.
   */
  afterHistory(cmd: Command | null, redo: boolean): Command | null {
    this.selected = null;
    if (cmd instanceof FlowEdit && cmd.obj === this.obj) this.cursor = { index: redo ? cmd.cursorRedo : cmd.cursorUndo, lineStart: false };
    this.cursor = { index: this.cursorIndex, lineStart: this.cursor.lineStart };
    this.host.redrawMain();
    this.stateChanged();
    return cmd;
  }

  /** Pen-down in text focus: a zone stroke, a tap on the block, or null (elsewhere the pen does nothing). */
  down(points: InputPoint[]): PenGesture | null {
    const first = points[0];
    const z = this.zone();
    const obj = this.obj;
    if (!obj || !first) return null;
    if (!this.zoneHidden && rectContains(z, first)) {
      if (obj.broken) {
        this.host.toast('Блок не прочитался и открыт только для просмотра');
        return CONSUMED;
      }
      this.typing.finish(); // typing and a handwritten pass never mix: the typed word ends first
      return new ZoneStroke(this.pause, this.host, { x: z.x, y: z.y, scale: 1 }, points);
    }
    if (!obj.broken && rectContains(this.tapRegion(obj), first)) return new TapGesture(first, (p) => this.tap(p));
    return null;
  }

  /** Does a double-tap at screen point `p` leave focus (outside the tap region of the block, see tapRegion, and outside the zone)? */
  exitsOnDoubleTap(p: Vec, pageCam: Camera): boolean {
    return this.obj !== null && !rectContains(this.tapRegion(this.obj, pageCam), p) && (this.zoneHidden || !rectContains(this.zone(), p));
  }

  /**
   * The "Удалить слово" button: deletes the selected word as one step; the cursor stands where the word was.
   * A word still being written is ended first and replaces the selected one — then there is nothing left to delete.
   */
  deleteSelected(): void {
    this.pause.flush();
    this.typing.finish();
    const obj = this.obj;
    const i = this.selectedIndex;
    if (!obj || i === null) return;
    const lineStart = startsWrappedLine(obj.layout, i);
    const cmd = deleteWord(this.host.page, obj, i);
    this.selected = null;
    if (cmd) {
      this.cursor = { index: i, lineStart };
      this.host.record(cmd, obj);
    }
    this.host.redrawMain();
    this.stateChanged();
  }

  /**
   * `count` words were put into the flow from gap `at` by the clipboard (step 10.3; the edit is already recorded):
   * the last of them is selected, by the clipboard (see `selectedByBuffer`; the cursor, not shown while a word is selected, stands after them), the line is
   * brought into view.
   */
  pasted(at: number, count: number): void {
    const obj = this.obj;
    if (!obj || count < 1) return;
    this.selected = Math.min(at + count - 1, obj.items.length - 1);
    this.bufferSelected = true;
    this.cursor = { index: at + count, lineStart: false };
    this.host.redrawMain();
    this.stateChanged();
    this.wordAdded(obj, this.cursorLineRect(obj));
  }

  /** Screen rectangle where a pen tap counts: the block, wider when a long word runs past its right edge. */
  private tapRegion(obj: TextObject, cam: Camera = this.host.pageCam): Rect {
    const b = obj.bounds;
    const right = flowRight(obj.layout, obj.widthsOf());
    return rectToScreen(cam, { ...b, w: Math.max(b.w, right) });
  }

  /**
   * A pen tap at screen point `p`. A word being written ends first (it lands at the old
   * cursor or replaces the old selection), then the tap applies to the block as it is now.
   * A tap on a word selects it (on the selected word — unselects, the cursor stays; on
   * another word — moves the selection); a tap on a gap puts the cursor there and unselects.
   */
  private tap(p: Vec): void {
    this.pause.flush();
    this.typing.finish();
    const obj = this.obj;
    if (!obj || obj.broken) return;
    const cam = this.host.pageCam;
    const b = obj.bounds;
    const local = { x: (p.x - cam.x) / cam.scale - b.x, y: (p.y - cam.y) / cam.scale - b.y };
    const t = tapTarget(obj.layout, obj.widthsOf(), local);
    if (t.kind === 'word') {
      this.selected = this.selected === t.index ? null : t.index;
    } else {
      this.selected = null;
      this.cursor = { index: t.index, lineStart: t.lineStart };
    }
    this.host.redrawMain();
    this.stateChanged();
  }

  /**
   * One pass of the zone ends: its words (split by gaps and by the dash, each normalized
   * "as written") go in as ONE step, in order, at the cursor or in place of the selected
   * word; the cursor stands after the last one. A pass without ink (only a dash) does nothing.
   */
  private commit(strokes: Stroke[]): void {
    const obj = this.obj;
    const picked = this.selectedIndex;
    const target = obj && picked !== null ? obj.items[picked] : undefined;
    if (obj && picked !== null && target?.type === 'ink' && strokes.every((s) => isSpaceDash(s, ZONE))) {
      this.splitSelected(obj, picked, target, strokes);
      return;
    }
    const glyphs = splitWords(strokes, ZONE).flatMap((w) => normalizeWord(w, ZONE)?.glyph ?? []);
    this.host.redrawMain();
    if (!obj || glyphs.length === 0) return;
    const sel = this.selectedIndex;
    const at = sel ?? this.cursorIndex;
    const cmd = sel !== null ? replaceWithWords(this.host.page, obj, sel, glyphs) : insertWords(this.host.page, obj, at, glyphs);
    if (!cmd) {
      this.host.toast(`${glyphs.length > 1 ? 'Фраза не вставлена' : 'Слово не вставлено'}: страница не больше ${this.host.ceilingText}`);
      return;
    }
    this.selected = null;
    this.cursor = { index: at + glyphs.length, lineStart: false };
    this.host.record(cmd, obj);
    this.stateChanged();
    this.wordAdded(obj, this.cursorLineRect(obj));
  }

  /**
   * A pass of dashes only with a handwritten word selected cuts it at the x of each dash (see
   * splitGlyph) as ONE step; the cursor stands after the first part. Nothing to cut (no ink on
   * both sides of any dash) or no room on the page: nothing changes, a toast, the word stays selected.
   */
  private splitSelected(obj: TextObject, index: number, glyph: InkGlyph, dashes: readonly Stroke[]): void {
    this.host.redrawMain();
    const parts = splitGlyph(glyph, cutsFromDashes(dashes, glyph, ZONE, this.zone().w));
    if (!parts) {
      this.host.toast('Прочерк не делит слово: чернила нужны по обе его стороны');
      return;
    }
    const cmd = splitWord(this.host.page, obj, index, parts);
    if (!cmd) {
      this.host.toast(`Слово не разбито: страница не больше ${this.host.ceilingText}`);
      return;
    }
    this.selected = null;
    this.cursor = { index: index + 1, lineStart: false };
    this.host.record(cmd, obj);
    this.stateChanged();
    this.wordAdded(obj, this.cursorLineRect(obj));
  }

  /** The line of the cursor in page coordinates, the block's full width. */
  private cursorLineRect(obj: TextObject): Rect {
    const b = obj.bounds;
    const { line } = this.cursorPlace!;
    return { x: b.x, y: b.y + line * LINE_HEIGHT, w: b.w, h: LINE_HEIGHT };
  }

  draw(ctx: CanvasRenderingContext2D, mix: number): void {
    const obj = this.obj;
    if (!obj) return;
    if (!this.zoneHidden) drawInputZone(ctx, this.zone(), this.pause.strokes, mix, (s) => isSpaceDash(s, ZONE), this.currentSample());
    if (obj.broken) return;
    const cam = this.host.pageCam;
    const b = obj.bounds;
    const s = cam.scale;
    const at = (x: number, y: number) => ({ x: (b.x + x) * s + cam.x, y: (b.y + y) * s + cam.y });
    const widths = obj.widthsOf();
    const sel = this.selectedIndex;
    const d = this.typing.draft;
    if (d && d.text !== '') {
      const r = wordRect(obj.layout, widths, d.index); // the word being typed is underlined
      drawDraftMark(ctx, { ...at(r.x, r.y), w: r.w * s, h: r.h * s }, mix);
    }
    if (sel !== null && !(d && d.text !== '')) {
      const r = wordRect(obj.layout, widths, sel);
      drawWordSelection(ctx, { ...at(r.x, r.y), w: r.w * s, h: r.h * s }, mix);
    } else {
      const c = this.cursorPlace!;
      const top = at(c.x, c.line * LINE_HEIGHT);
      drawCursor(ctx, top.x, top.y, LINE_HEIGHT * s, mix);
    }
  }
}
