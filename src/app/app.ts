// Page app: cameras, focus mode, input routing, undo/redo and the frame loop.
// Rendering of the page is in pageView.ts, previews in previews.ts, panels in
// toolbars.ts, the minimap in minimapView.ts, loading/saving in session.ts, pen
// gestures in penTools.ts / selectTool.ts / lassoTool.ts; logic lives in the pure
// modules (model/, view/, ink/, input/).

import type { Stroke } from '../ink/stroke';
import { InputLayer } from '../input/dom';
import type { InputEvent, InputPoint } from '../input/types';
import type { CanvasObject } from '../model/canvasObject';
import { createBlock } from '../model/edits';
import { MAX_PAGE_SIDE } from '../model/growth';
import { Histories, type Command } from '../model/history';
import { NEW_CANVAS_H, NEW_CANVAS_W } from '../model/migrate';
import { Breadcrumbs } from '../view/breadcrumbs';
import {
  CANVAS_SCALE,
  IDENTITY,
  PAGE_SCALE,
  composeCanvas,
  easeInOut,
  lerpCamera,
  pan,
  pinch,
  rectContains,
  screenToBlock,
  toWorld,
  visibleWorld,
  type Camera,
  type Vec,
} from '../view/camera';
import { focusFrame, type Insets } from '../view/layout';
import { centerOn } from '../view/minimap';
import { Diagnostics } from './diagnostics';
import { checkSaveText, diagText } from './diagPanel';
import { LassoTool } from './lassoTool';
import { MinimapView } from './minimapView';
import { overviewCamera, renderPage } from './pageView';
import { CONSUMED, EraseGesture, InkGesture, type PenGesture } from './penTools';
import { rectDistance } from './previewPlan';
import { PreviewManager } from './previews';
import { drawStrokeClipped, rectToScreen } from './render';
import type { TransferHost } from './pageTransfer';
import { SelectTool, type SelectHost } from './selectTool';
import { PageSession, TEST_PAGE_TITLE, openTestPage, openUserPage } from './session';
import { Toast, Toolbars, initialTools, renderCrumbs } from './toolbars';

const FOCUS_ANIM_MS = 350;
const CRUMB_ANIM_MS = 300;
/** Screen space reserved for the top bar (crumbs, exit button); the bottom toolbar is measured. */
const TOP_BAR = 64;
const FOCUS_FILL = 0.92;
/** Preview building gets the rest of this much of each frame (at least MIN_SLICE_MS). */
const FRAME_WORK_MS = 8;
const MIN_SLICE_MS = 2;
const CEILING = `${MAX_PAGE_SIDE.toLocaleString('ru-RU')} × ${MAX_PAGE_SIDE.toLocaleString('ru-RU')}`;

interface Anim {
  start: number;
  dur: number;
  fromPage: Camera;
  toPage: Camera;
  fromInner: Camera;
  toInner: Camera;
  done?: () => void;
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

export class App {
  private W = 0;
  private H = 0;
  private dpr = 1;
  private readonly mainCanvas = $('main') as HTMLCanvasElement;
  private readonly activeCanvas = $('active') as HTMLCanvasElement;
  private readonly mainCtx: CanvasRenderingContext2D;
  private readonly activeCtx: CanvasRenderingContext2D;

  private session: PageSession | null = null;
  /** The user's page session, kept while the К-5 test page is open. */
  private userSession: PageSession | null = null;
  private busy = false;
  private pageCam: Camera = IDENTITY;
  /** Screen strips of the top bar and the bottom toolbar (measured). */
  private bars: Insets = { top: TOP_BAR, bottom: 80 };
  /** The user moved the page camera; until then a resize re-fits the overview. */
  private camTouched = false;

  /** Block in focus (null on the page). */
  private focus: CanvasObject | null = null;
  /** Block drawn from vectors: the focused one, also while the exit animation runs. */
  private vectorBlock: CanvasObject | null = null;
  /** Block that left focus: drawn as vectors until its new preview is ready. */
  private keepVector: CanvasObject | null = null;
  /** Last block that was in focus: target of "Проверить сохранение" outside focus. */
  private lastFocused: CanvasObject | null = null;
  private savedPageCam: Camera | null = null;
  private inner: Camera = IDENTITY;
  private crumbs: Breadcrumbs | null = null;
  private anim: Anim | null = null;
  private snapshot: { page: Camera; inner: Camera } | null = null;

  private readonly toolbars: Toolbars;
  /** What the pen is doing right now (null: pen up). */
  private gesture: PenGesture | null = null;
  /** Undo/redo of the current page (session memory only, Р-6.10). */
  private readonly histories = new Histories();
  private readonly host: SelectHost = this.makeHost();
  private readonly select = new SelectTool(this.host, $('selbar'));
  private readonly lasso = new LassoTool(this.host, $('lassobar'));

  private readonly previews = new PreviewManager();
  private previewVersion = 0;
  private readonly minimap: MinimapView;
  private mainDirty = true;
  private activeDirty = false;
  private lastFocusStrokes = 0;
  private lastAnnotationStrokes = 0;

  private readonly diag = new Diagnostics();
  private diagVisible = false;
  private lastDiagUpdate = 0;
  private deviceId = '—';
  private errors: string[] = [];
  private readonly toaster = new Toast($('toast'));
  /** Extra diagnostics lines (version, offline shell, storage) supplied from outside. */
  diagExtra: () => string[] = () => [];

  constructor() {
    this.mainCtx = this.mainCanvas.getContext('2d', { alpha: false })!;
    // Р-5.3 / step 0: low-latency context for the active stroke (Chromium honours it, Safari ignores it).
    this.activeCtx = this.activeCanvas.getContext('2d', { desynchronized: true })!;

    new InputLayer($('work'), {
      onEvent: (e) => this.onInput(e),
      onRaw: (raw, supported) => this.diag.onRaw(raw, supported),
    });
    this.minimap = new MinimapView($('minimap') as HTMLCanvasElement, (p) => {
      this.finishAnim();
      this.camTouched = true;
      this.pageCam = centerOn(this.pageCam, p, this.W, this.H);
      this.mainDirty = true;
    });
    this.toolbars = new Toolbars(initialTools(), $('penbar'), $('pagebar'), () => this.toolsChanged(), {
      undo: () => this.undoRedo(false),
      redo: () => this.undoRedo(true),
    });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.buildUi();
    const flush = () => void this.session?.flush();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);

    void this.boot();
    requestAnimationFrame(() => this.frame());
  }

  private get page() {
    return this.session?.page ?? null;
  }

  // ---------- layout ----------

  private resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    this.W = window.innerWidth;
    this.H = window.innerHeight;
    for (const c of [this.mainCanvas, this.activeCanvas]) {
      c.width = Math.round(this.W * this.dpr);
      c.height = Math.round(this.H * this.dpr);
      c.style.width = `${this.W}px`;
      c.style.height = `${this.H}px`;
    }
    if (!this.camTouched && !this.focus && this.session) this.pageCam = this.overviewCamera();
    this.measureBars();
    this.finishAnim();
    if (this.focus) this.pageCam = this.focusCamera(this.focus); // re-frame for the new size and toolbar height
    this.mainDirty = true;
    this.activeDirty = true;
  }

  private overviewCamera(): Camera {
    return this.page ? overviewCamera(this.page, this.W, this.H) : IDENTITY;
  }

  /** After UI changes and resizes: the bottom toolbar may have 1 or 2 rows. */
  private measureBars(): void {
    this.bars = { top: TOP_BAR, bottom: this.toolbars.bottomInset(this.H) };
  }

  private focusCamera(b: CanvasObject): Camera {
    return focusFrame(b.bounds, this.W, this.H, this.bars, FOCUS_FILL, PAGE_SCALE);
  }

  /** local → screen camera of the focused block. */
  private canvasCam(): Camera {
    const b = this.vectorBlock ?? this.focus;
    return b ? composeCanvas(this.pageCam, b.bounds, this.inner) : this.pageCam;
  }

  // ---------- pages ----------

  private async boot(): Promise<void> {
    const r = await openUserPage((e) => this.saveError(e));
    this.deviceId = r.deviceId;
    this.errors = r.errors;
    this.userSession = r.session;
    this.setSession(r.session);
    if (r.origin === 'migrated') this.toast('Рисунки шага 0 перенесены на страницу');
  }

  /** For .wbpage export/import (pageTransfer.ts). */
  transferHost(): TransferHost {
    return {
      flushedPage: async () => (await this.session?.flush(), this.page),
      userPage: () => this.userSession?.page ?? null,
      flushUser: async () => this.userSession?.flush(),
      showUserSession: (s, errors) => {
        this.errors = errors;
        this.userSession = s;
        this.setSession(s);
      },
      saveError: (e) => this.saveError(e),
      report: (t) => ($('check-result').textContent = t),
    };
  }

  private saveError(e: unknown): void {
    this.errors = [...this.errors.filter((m) => !m.startsWith('Ошибка сохранения')), `Ошибка сохранения: ${String(e)}`];
  }

  private setSession(s: PageSession): void {
    this.cancelPen();
    this.session = s;
    this.previews.clear();
    this.histories.clear();
    this.select.clear();
    this.lasso.clear();
    this.focus = this.vectorBlock = this.keepVector = this.lastFocused = null;
    this.crumbs = null;
    this.anim = null;
    this.camTouched = false;
    this.pageCam = this.overviewCamera();
    this.mainDirty = this.activeDirty = true;
    this.updateUi();
  }

  private async toggleTestPage(): Promise<void> {
    if (this.busy || !this.session) return;
    this.busy = true;
    const btn = $('test-page') as HTMLButtonElement;
    btn.disabled = true;
    try {
      if (this.focus) this.exitFocus(performance.now());
      this.finishAnim();
      await this.session.flush();
      if (this.session !== this.userSession && this.userSession) {
        this.setSession(this.userSession);
      } else {
        this.session = null; // no input while generating
        this.previews.clear();
        this.mainDirty = true;
        this.updateUi();
        const r = await openTestPage(
          (e) => this.saveError(e),
          (t) => ($('check-result').textContent = $('hint').textContent = t),
        );
        this.errors = [...this.errors, ...r.errors];
        this.setSession(r.session);
        $('check-result').textContent = `${TEST_PAGE_TITLE}: ${r.session.page.live.length} canvas.`;
      }
    } finally {
      this.busy = false;
      btn.disabled = false;
      this.updateUi();
    }
  }

  // ---------- focus ----------

  private enterFocus(b: CanvasObject, now: number): void {
    this.finishAnim();
    this.camTouched = true;
    this.cancelPen();
    this.select.clear();
    this.savedPageCam = this.pageCam;
    this.focus = b;
    this.vectorBlock = b;
    this.keepVector = null;
    this.lastFocused = b;
    this.inner = IDENTITY;
    this.crumbs = new Breadcrumbs(IDENTITY, now);
    this.updateUi(); // shows the pen panel first: its height is measured for the frame
    this.startAnim(now, FOCUS_ANIM_MS, this.focusCamera(b), IDENTITY);
  }

  private exitFocus(now: number): void {
    const b = this.focus;
    if (!b) return;
    this.finishAnim();
    this.cancelPen();
    this.lasso.clear();
    this.focus = null;
    this.crumbs = null;
    this.startAnim(now, FOCUS_ANIM_MS, this.savedPageCam ?? this.overviewCamera(), IDENTITY, () => {
      this.vectorBlock = null;
      this.keepVector = b; // vectors until the preview of the new content is ready
    });
    this.updateUi();
  }

  private startAnim(now: number, dur: number, toPage: Camera, toInner: Camera, done?: () => void): void {
    this.anim = { start: now, dur, fromPage: this.pageCam, toPage, fromInner: this.inner, toInner, done };
  }

  private stepAnim(now: number): void {
    const a = this.anim;
    if (!a) return;
    const raw = Math.min(1, (now - a.start) / a.dur);
    const t = easeInOut(raw);
    this.pageCam = lerpCamera(a.fromPage, a.toPage, t, this.W, this.H);
    const b = this.vectorBlock;
    this.setInner(b ? lerpCamera(a.fromInner, a.toInner, t, b.bounds.w, b.bounds.h) : a.toInner, now);
    if (raw >= 1) {
      this.pageCam = a.toPage;
      this.setInner(a.toInner, now);
      this.anim = null;
      a.done?.();
    }
    this.mainDirty = true;
  }

  /** Jump to the end of a running animation (any new input interrupts it). */
  private finishAnim(): void {
    if (this.anim) this.stepAnim(this.anim.start + this.anim.dur);
  }

  private setInner(cam: Camera, now: number): void {
    this.inner = cam;
    if (this.crumbs) {
      const before = this.crumbs.crumbs;
      this.crumbs.observe(cam, now);
      if (this.crumbs.crumbs !== before) this.renderCrumbs();
    }
  }

  // ---------- input ----------

  private onInput(e: InputEvent): void {
    if (!this.session) return; // page not loaded yet
    const now = performance.now();
    switch (e.type) {
      case 'penDown':
        this.finishAnim();
        this.penDown(e.points);
        break;
      case 'penMove':
        this.penMove(e.points, e.predicted);
        break;
      case 'penUp':
        this.penUp();
        break;
      case 'gestureStart':
        this.finishAnim();
        this.camTouched = true;
        this.snapshot = { page: this.pageCam, inner: this.inner };
        break;
      case 'pan':
        if (this.focus) this.setInner(pan(this.inner, e.dx / this.pageCam.scale, e.dy / this.pageCam.scale), now);
        else this.pageCam = pan(this.pageCam, e.dx, e.dy);
        this.mainDirty = true;
        break;
      case 'pinch':
        if (this.focus) {
          const o = this.focus.bounds;
          const tb = (p: Vec) => screenToBlock(this.pageCam, o, p);
          this.setInner(pinch(this.inner, tb(e.prevA), tb(e.prevB), tb(e.curA), tb(e.curB), CANVAS_SCALE), now);
        } else {
          this.pageCam = pinch(this.pageCam, e.prevA, e.prevB, e.curA, e.curB, PAGE_SCALE);
        }
        this.mainDirty = true;
        break;
      case 'gestureEnd':
        this.snapshot = null;
        break;
      case 'gestureCancel':
        // Palm rejection: a gesture started by the palm before the pen landed is undone.
        if (this.snapshot) {
          this.pageCam = this.snapshot.page;
          this.setInner(this.snapshot.inner, now);
          this.snapshot = null;
          this.mainDirty = true;
        }
        break;
      case 'doubleTap': {
        const p = toWorld(this.pageCam, e);
        if (this.focus) {
          if (!rectContains(this.focus.bounds, p)) this.exitFocus(now);
        } else {
          const hit = this.session.page.hit(p);
          if (hit) this.enterFocus(hit, now);
        }
        break;
      }
    }
  }

  private penDown(points: InputPoint[]): void {
    const first = points[0]!;
    const tools = this.toolbars.state;
    const b = this.focus;
    this.activeDirty = true;
    if (b) {
      if (!rectContains(rectToScreen(this.pageCam, b.bounds), first)) return; // pen outside the focused canvas
      if (b.broken) return this.refuse('Блок не прочитался и открыт только для просмотра');
      const cam = this.canvasCam();
      if (tools.focusTool === 'lasso') this.gesture = this.lasso.down(first, b, cam);
      else if (tools.focusTool === 'eraser') this.gesture = new EraseGesture(this.host, b, cam, points);
      else this.gesture = new InkGesture(this.host, b, cam, { color: tools.focusColor, widthPx: tools.focusWidth }, points);
      return;
    }
    if (tools.pageTool === 'select') {
      this.gesture = this.select.down(first);
      return;
    }
    if (tools.pageTool === 'newCanvas') return this.newCanvas(toWorld(this.pageCam, first));
    if (this.session!.page.annotations.broken) return this.refuse('Аннотации не прочитались и открыты только для просмотра');
    this.gesture =
      tools.pageTool === 'eraser'
        ? new EraseGesture(this.host, 'annotations', this.pageCam, points)
        : new InkGesture(this.host, 'annotations', this.pageCam, { color: tools.annColor, widthPx: tools.annWidth }, points);
  }

  private refuse(msg: string): void {
    this.gesture = CONSUMED;
    this.toast(msg);
  }

  private newCanvas(center: Vec): void {
    const rect = { x: center.x - NEW_CANVAS_W / 2, y: center.y - NEW_CANVAS_H / 2, w: NEW_CANVAS_W, h: NEW_CANVAS_H };
    const created = createBlock(this.session!.page, rect);
    this.gesture = CONSUMED;
    if (!created) return this.toast(`Здесь нельзя: страница не больше ${CEILING}`);
    this.toolbars.state.pageTool = 'quickPen';
    this.record(created.cmd);
    this.updateUi();
  }

  private penMove(points: InputPoint[], predicted: InputPoint[]): void {
    this.gesture?.move(points, predicted);
    this.activeDirty = true;
  }

  private penUp(): void {
    const g = this.gesture;
    this.gesture = null;
    this.activeDirty = true;
    g?.up();
  }

  /** Interrupts the pen gesture (what was already applied is kept and recorded). */
  private cancelPen(): void {
    const g = this.gesture;
    this.gesture = null;
    this.activeDirty = true;
    g?.cancel();
  }

  // ---------- edits and history ----------

  private makeHost(): SelectHost {
    const app = this;
    return {
      get page() {
        return app.session!.page;
      },
      get pageCam() {
        return app.pageCam;
      },
      ceilingText: CEILING,
      record: (cmd, scope, redraw) => app.record(cmd, scope, redraw),
      changed: (id) => {
        app.session?.objectChanged(id);
        app.mainDirty = true;
      },
      drawFinished: (b, stroke, cam) => app.drawFinished(b, stroke, cam),
      redrawMain: () => (app.mainDirty = true),
      toast: (m) => app.toast(m),
      canvasHistory: (id) => app.histories.peekCanvas(id),
      resized: (o) => app.showVectorsUntilPreview(o),
      enterFocus: (o) => app.enterFocus(o, performance.now()),
      deleted: (o) => app.previews.forget(o.id),
    };
  }

  /** Records an applied edit as one undo step (canvas `scope` or the page) and saves it. */
  private record(cmd: Command | null, scope?: CanvasObject, redraw = true): void {
    if (!cmd) return;
    (scope ? this.histories.canvas(scope.id) : this.histories.page).push(cmd);
    this.edited(cmd);
    if (redraw) this.mainDirty = true;
  }

  private edited(cmd: Command): void {
    this.session?.objectChanged(cmd.target);
    const o = this.page?.find(cmd.target);
    if (o?.deleted) this.previews.forget(o.id);
    this.select.validate();
    this.refreshButtons();
  }

  /** Undo/redo: of the focused canvas in focus, of the page outside focus. */
  private undoRedo(redo: boolean): void {
    if (!this.session) return;
    this.cancelPen();
    this.lasso.clear();
    const h = this.focus ? this.histories.canvas(this.focus.id) : this.histories.page;
    const cmd = redo ? h.redo() : h.undo();
    if (!cmd) return;
    const o = this.page?.find(cmd.target);
    if (o && !this.focus) this.showVectorsUntilPreview(o);
    this.edited(cmd);
    this.mainDirty = true;
  }

  /** After a resize: vectors (when outlines are cached) instead of a placeholder until the new preview is built. */
  private showVectorsUntilPreview(o: CanvasObject): void {
    if (!o.deleted && o.strokes.length > 0 && o.outlines.size >= o.strokes.length && !this.previews.fresh(o)) this.keepVector = o;
  }

  private drawFinished(b: CanvasObject, stroke: Stroke, cam: Camera): void {
    // Move the finished stroke to the main layer without redrawing the rest.
    if (this.mainDirty || b !== this.focus) this.mainDirty = true;
    else drawStrokeClipped(this.mainCtx, this.dpr, rectToScreen(this.pageCam, b.bounds), stroke, cam, b.outlines.get(stroke));
  }

  // ---------- rendering ----------

  private frame(): void {
    const start = performance.now();
    this.diag.onFrame(start);
    this.stepAnim(start);
    if (this.crumbs && !this.anim && this.crumbs.tick(start)) this.renderCrumbs();
    if (this.previews.version !== this.previewVersion) {
      this.previewVersion = this.previews.version;
      this.mainDirty = true;
    }
    if (this.mainDirty) this.renderMain();
    if (this.activeDirty) this.renderActive();
    const page = this.page;
    if (page && !this.focus) {
      const view = visibleWorld(this.pageCam, this.W, this.H);
      const deadline = Math.max(performance.now() + MIN_SLICE_MS, start + FRAME_WORK_MS);
      this.previews.step(deadline, (id) => {
        const o = page.find(id);
        return o ? rectDistance(o.bounds, view) : Infinity;
      });
    }
    if (this.diagVisible && start - this.lastDiagUpdate > 200) {
      this.lastDiagUpdate = start;
      this.renderDiag(start);
    }
    this.diag.onFrameWork(performance.now() - start);
    requestAnimationFrame(() => this.frame());
  }

  private renderMain(): void {
    this.mainDirty = false;
    const ctx = this.mainCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const page = this.page;
    if (!page) {
      ctx.fillStyle = '#e9ecf1';
      ctx.fillRect(0, 0, this.W, this.H);
      return;
    }
    if (this.keepVector && this.previews.fresh(this.keepVector)) this.keepVector = null;
    const r = renderPage(
      ctx,
      {
        page,
        pageCam: this.pageCam,
        W: this.W,
        H: this.H,
        dpr: this.dpr,
        vectorObj: this.vectorBlock,
        inner: this.inner,
        focus: this.focus,
        previews: this.previews,
        drag: this.focus ? null : this.select.override,
      },
      this.keepVector,
    );
    this.lastFocusStrokes = r.focusStrokes;
    this.lastAnnotationStrokes = r.annotationStrokes;
    // Outline caches are released for blocks back on their raster preview.
    for (const o of page.live) {
      if (o.outlines.size > 0 && o !== this.vectorBlock && o !== this.keepVector && !r.vectorDrawn.has(o) && !this.previews.isWarmWanted(o)) {
        o.outlines.clear();
      }
    }
    if (this.focus) {
      this.lasso.drawOverlay(ctx, this.canvasCam(), rectToScreen(this.pageCam, this.focus.bounds));
    } else {
      this.select.drawOverlay(ctx, this.pageCam);
      this.minimap.draw(page, this.pageCam, this.W, this.H, this.dpr);
    }
    this.select.layoutBar(this.pageCam, this.W, this.H, !this.focus && !this.anim, this.bars);
    this.lasso.layoutBar(this.canvasCam(), this.W, this.H, this.focus !== null && !this.anim, this.bars);
  }

  private renderActive(): void {
    this.activeDirty = false;
    const ctx = this.activeCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    this.gesture?.drawActive(ctx);
  }

  // ---------- UI ----------

  private toast(msg: string): void {
    this.toaster.show(msg);
  }

  private buildUi(): void {
    $('exit').addEventListener('click', () => this.exitFocus(performance.now()));
    $('diag-toggle').addEventListener('click', () => {
      this.diagVisible = !this.diagVisible;
      $('diag').classList.toggle('hidden', !this.diagVisible);
      if (this.diagVisible) this.renderDiag(performance.now());
    });
    $('check-save').addEventListener('click', () => this.checkSave());
    $('clear-data').addEventListener('click', () => void this.clearData());
    $('test-page').addEventListener('click', () => void this.toggleTestPage());
    this.updateUi();
  }

  private toolsChanged(): void {
    const t = this.toolbars.state;
    if (t.pageTool !== 'select') this.select.clear();
    if (t.focusTool !== 'lasso') this.lasso.clear();
    this.updateUi();
  }

  private refreshButtons(): void {
    const h = this.focus ? this.histories.peekCanvas(this.focus.id) : this.histories.page;
    this.toolbars.update(this.focus !== null, this.session !== null, h?.canUndo ?? false, h?.canRedo ?? false);
  }

  private updateUi(): void {
    const inFocus = this.focus !== null;
    const ready = this.session !== null;
    this.refreshButtons();
    this.measureBars();
    $('exit').classList.toggle('hidden', !inFocus);
    $('crumbs').classList.toggle('hidden', !inFocus);
    this.minimap.setVisible(!inFocus && ready);
    const hint = $('hint');
    hint.classList.toggle('hidden', inFocus || ready);
    hint.textContent = 'Загрузка…';
    const onTest = ready && this.session !== this.userSession;
    $('test-page').textContent = onTest ? 'Вернуться к своей странице' : 'Открыть тестовую страницу К-5';
    this.renderCrumbs();
    this.mainDirty = true;
  }

  private renderCrumbs(): void {
    renderCrumbs($('crumbs'), this.crumbs, (c, i) => {
      const now = performance.now();
      if (i === 0) this.exitFocus(now); // М-8: crumb ×1 leaves focus
      else {
        this.finishAnim();
        this.startAnim(now, CRUMB_ANIM_MS, this.pageCam, c.camera);
      }
    });
  }

  private renderDiag(now: number): void {
    $('diag-text').textContent = diagText(now, {
      diag: this.diag,
      block: this.focus ?? this.vectorBlock,
      page: this.page,
      previews: this.previews.stats(),
      pageScale: this.pageCam.scale,
      innerScale: this.inner.scale,
      focusStrokes: this.lastFocusStrokes,
      annotationStrokes: this.lastAnnotationStrokes,
      session: this.session,
      deviceId: this.deviceId,
      extra: this.diagExtra(),
      errors: this.errors,
    });
  }

  private checkSave(): void {
    $('check-result').textContent = checkSaveText(this.focus ?? this.lastFocused);
  }

  /** Removes all strokes (blocks and annotations) of the current page; blocks stay. */
  private async clearData(): Promise<void> {
    const s = this.session;
    if (!s || !confirm(`Удалить все штрихи и аннотации на странице «${s.page.title}»? Блоки останутся. Отменить нельзя.`)) return;
    this.cancelPen();
    this.lasso.clear();
    this.histories.clear();
    this.refreshButtons();
    const done = s.clearStrokes();
    this.mainDirty = true;
    $('check-result').textContent = (await done) ? 'Данные очищены.' : 'Не удалось сохранить очистку (см. диагностику).';
  }
}
