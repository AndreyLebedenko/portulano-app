// Page app: cameras, focus mode, input routing and the frame loop. Rendering of
// the page is in pageView.ts, previews in previews.ts, panels in toolbars.ts,
// the minimap in minimapView.ts, loading/saving in session.ts; logic lives in the
// pure modules (model/, view/, ink/, input/).

import { ActiveStroke } from '../ink/activeStroke';
import { eraserHits, sampleSegment } from '../ink/geometry';
import { Tool, bboxIntersects, type InkPoint, type Stroke } from '../ink/stroke';
import { InputLayer } from '../input/dom';
import type { InputEvent, InputPoint } from '../input/types';
import { bboxToRect } from '../model/annotations';
import type { CanvasObject } from '../model/canvasObject';
import { MAX_PAGE_SIDE } from '../model/growth';
import { NEW_CANVAS_H, NEW_CANVAS_W } from '../model/migrate';
import { Breadcrumbs } from '../view/breadcrumbs';
import {
  CANVAS_SCALE,
  IDENTITY,
  PAGE_SCALE,
  composeCanvas,
  easeInOut,
  fitRect,
  lerpCamera,
  pan,
  pinch,
  rectContains,
  screenToBlock,
  toScreen,
  toWorld,
  visibleWorld,
  type Camera,
  type Vec,
} from '../view/camera';
import { centerOn } from '../view/minimap';
import { Diagnostics } from './diagnostics';
import { checkSaveText, diagText } from './diagPanel';
import { MinimapView } from './minimapView';
import { overviewCamera, renderPage } from './pageView';
import { rectDistance } from './previewPlan';
import { PreviewManager } from './previews';
import { drawLiveStroke, drawStroke, rectToScreen, strokeBounds } from './render';
import { ERASER_RADIUS_PX } from './scene';
import { PageSession, TEST_PAGE_TITLE, openTestPage, openUserPage } from './session';
import { Toast, Toolbars, initialTools, renderCrumbs } from './toolbars';

const FOCUS_ANIM_MS = 350;
const CRUMB_ANIM_MS = 300;
/** Screen space reserved for the top bar (crumbs) and the pen panel in focus. */
const TOP_BAR = 64;
const BOTTOM_BAR = 80;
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

/** What the pen is doing right now. */
type PenMode =
  | { kind: 'none' }
  | { kind: 'ink'; target: CanvasObject | 'annotations'; stroke: ActiveStroke; cam: Camera; simulate: boolean }
  | { kind: 'erase'; target: CanvasObject | 'annotations'; cam: Camera; last: Vec | null; screen: Vec | null }
  /** The pen-down was consumed (new canvas, refused stroke): ignore until pen up. */
  | { kind: 'consumed' };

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
  private pen: PenMode = { kind: 'none' };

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
    this.toolbars = new Toolbars(initialTools(), $('penbar'), $('pagebar'), () => this.updateUi());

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
    this.mainDirty = true;
    this.activeDirty = true;
  }

  private overviewCamera(): Camera {
    return this.page ? overviewCamera(this.page, this.W, this.H) : IDENTITY;
  }

  private focusCamera(b: CanvasObject): Camera {
    const cam = fitRect(b.bounds, this.W, this.H - TOP_BAR - BOTTOM_BAR, FOCUS_FILL, PAGE_SCALE);
    return { ...cam, y: cam.y + TOP_BAR };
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

  private saveError(e: unknown): void {
    this.errors = [...this.errors.filter((m) => !m.startsWith('Ошибка сохранения')), `Ошибка сохранения: ${String(e)}`];
  }

  private setSession(s: PageSession): void {
    this.session = s;
    this.previews.clear();
    this.focus = this.vectorBlock = this.keepVector = this.lastFocused = null;
    this.crumbs = null;
    this.anim = null;
    this.pen = { kind: 'none' };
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
    this.savedPageCam = this.pageCam;
    this.focus = b;
    this.vectorBlock = b;
    this.keepVector = null;
    this.lastFocused = b;
    this.inner = IDENTITY;
    this.crumbs = new Breadcrumbs(IDENTITY, now);
    this.startAnim(now, FOCUS_ANIM_MS, this.focusCamera(b), IDENTITY);
    this.updateUi();
  }

  private exitFocus(now: number): void {
    const b = this.focus;
    if (!b) return;
    this.finishAnim();
    this.cancelPen();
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

  private toLocal(cam: Camera, p: InputPoint): InkPoint {
    const l = toWorld(cam, p);
    const q: InkPoint = { x: l.x, y: l.y, pressure: p.pressure, t: p.t };
    if (p.tiltX !== undefined) q.tiltX = p.tiltX;
    if (p.tiltY !== undefined) q.tiltY = p.tiltY;
    return q;
  }

  private penDown(points: InputPoint[]): void {
    const first = points[0]!;
    const tools = this.toolbars.state;
    const b = this.focus;
    let target: CanvasObject | 'annotations';
    let cam: Camera;
    let erase: boolean;
    let style: { color: number; widthPx: number };
    if (b) {
      if (!rectContains(rectToScreen(this.pageCam, b.bounds), first)) return; // pen outside the focused canvas
      if (b.broken) return this.refuse('Блок не прочитался и открыт только для просмотра');
      target = b;
      cam = this.canvasCam();
      erase = tools.focusTool === 'eraser';
      style = { color: tools.focusColor, widthPx: tools.focusWidth };
    } else {
      const page = this.session!.page;
      if (tools.pageTool === 'newCanvas') return this.newCanvas(toWorld(this.pageCam, first));
      if (page.annotations.broken) return this.refuse('Аннотации не прочитались и открыты только для просмотра');
      target = 'annotations';
      cam = this.pageCam;
      erase = tools.pageTool === 'eraser';
      style = { color: tools.annColor, widthPx: tools.annWidth };
    }
    if (erase) {
      this.pen = { kind: 'erase', target, cam, last: null, screen: null };
      this.erase(points);
      return;
    }
    const stroke = new ActiveStroke({ tool: Tool.Pen, ...style }, cam.scale);
    stroke.add(points.map((p) => this.toLocal(cam, p)));
    this.pen = { kind: 'ink', target, stroke, cam, simulate: first.pointerType === 'mouse' };
    this.activeDirty = true;
  }

  private refuse(msg: string): void {
    this.pen = { kind: 'consumed' };
    this.toast(msg);
  }

  private newCanvas(center: Vec): void {
    const s = this.session!;
    const rect = { x: center.x - NEW_CANVAS_W / 2, y: center.y - NEW_CANVAS_H / 2, w: NEW_CANVAS_W, h: NEW_CANVAS_H };
    const obj = s.page.addCanvas(rect);
    this.pen = { kind: 'consumed' };
    if (!obj) {
      this.toast(`Здесь нельзя: страница не больше ${CEILING}`);
      return;
    }
    s.objectChanged(obj.id);
    this.toolbars.state.pageTool = 'quickPen';
    this.mainDirty = true;
    this.updateUi();
  }

  private penMove(points: InputPoint[], predicted: InputPoint[]): void {
    const m = this.pen;
    if (m.kind === 'erase') return this.erase(points);
    if (m.kind !== 'ink') return;
    m.stroke.add(points.map((p) => this.toLocal(m.cam, p)));
    m.stroke.predict(predicted.map((p) => this.toLocal(m.cam, p)));
    this.activeDirty = true;
  }

  private penUp(): void {
    const m = this.pen;
    this.pen = { kind: 'none' };
    this.activeDirty = true;
    if (m.kind !== 'ink') return;
    const stroke = m.stroke.finish();
    const s = this.session;
    if (!stroke || !s) return;
    if (m.target === 'annotations') {
      if (!s.page.canPlace(bboxToRect(strokeBounds(stroke)))) {
        this.toast(`Штрих не сохранён: страница не больше ${CEILING}`);
        return;
      }
      s.page.annotations.add(stroke);
      s.annotationsChanged();
      this.mainDirty = true;
      return;
    }
    const b = m.target;
    b.addStroke(stroke);
    s.objectChanged(b.id);
    if (!this.mainDirty && b === this.focus) {
      // Move the finished stroke to the main layer without redrawing the rest.
      const ctx = this.mainCtx;
      const clip = rectToScreen(this.pageCam, b.bounds);
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(clip.x, clip.y, clip.w, clip.h);
      ctx.clip();
      drawStroke(ctx, stroke, m.cam, b.outlines.get(stroke));
      ctx.restore();
    } else {
      this.mainDirty = true;
    }
  }

  private cancelPen(): void {
    this.pen = { kind: 'none' };
    this.activeDirty = true;
  }

  private erase(points: InputPoint[]): void {
    const m = this.pen;
    const s = this.session;
    if (m.kind !== 'erase' || !s) return;
    const layer = m.target === 'annotations' ? s.page.annotations : m.target;
    const radius = ERASER_RADIUS_PX / m.cam.scale;
    let strokes: readonly Stroke[] = layer.strokes;
    const before = strokes.length;
    for (const sp of points) {
      const p = toWorld(m.cam, sp);
      const samples = m.last ? sampleSegment(m.last.x, m.last.y, p.x, p.y, radius) : [[p.x, p.y] as [number, number]];
      for (const [x, y] of samples) {
        const probe = { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius };
        strokes = strokes.filter((k) => !(bboxIntersects(strokeBounds(k), probe) && eraserHits(k, x, y, radius)));
      }
      m.last = p;
      m.screen = sp;
    }
    this.activeDirty = true;
    if (strokes.length !== before) {
      layer.setStrokes(strokes);
      if (m.target === 'annotations') s.annotationsChanged();
      else s.objectChanged(m.target.id);
      this.mainDirty = true;
    }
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
    if (!this.focus) this.minimap.draw(page, this.pageCam, this.W, this.H, this.dpr);
  }

  private renderActive(): void {
    this.activeDirty = false;
    const ctx = this.activeCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const m = this.pen;
    if (m.kind !== 'ink' && m.kind !== 'erase') return;
    ctx.save();
    if (m.target !== 'annotations') {
      const r = rectToScreen(this.pageCam, m.target.bounds);
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
    }
    if (m.kind === 'ink') {
      const pts = m.stroke.renderPoints().map((p) => ({ ...p, ...toScreen(m.cam, p) }));
      drawLiveStroke(ctx, pts, m.stroke.style.widthPx, m.stroke.style.color, m.simulate);
    } else if (m.screen) {
      ctx.beginPath();
      ctx.arc(m.screen.x, m.screen.y, ERASER_RADIUS_PX, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(60,60,60,0.8)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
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

  private updateUi(): void {
    const inFocus = this.focus !== null;
    const ready = this.session !== null;
    this.toolbars.update(inFocus, ready);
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
    for (const o of s.page.live) {
      if (o.broken || o.strokes.length === 0) continue;
      o.setStrokes([]);
      s.objectChanged(o.id);
    }
    if (!s.page.annotations.broken) {
      s.page.annotations.setStrokes([]);
      s.annotationsChanged();
    }
    this.mainDirty = true;
    await s.flush();
    $('check-result').textContent = s.hasPending ? 'Не удалось сохранить очистку (см. диагностику).' : 'Данные очищены.';
  }
}
