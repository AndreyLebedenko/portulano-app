// Step-0 prototype: page with canvas blocks, focus mode, deep zoom, pen panel,
// persistence and diagnostics. Logic lives in the pure modules; this file wires
// them to the DOM.

import { ActiveStroke } from '../ink/activeStroke';
import { checkRoundTrip, decodeInk, encodeInk } from '../ink/codec';
import { eraserHits, sampleSegment } from '../ink/geometry';
import { Tool, bboxIntersects, type InkPoint } from '../ink/stroke';
import { InputLayer } from '../input/dom';
import type { InputEvent, InputPoint } from '../input/types';
import { Breadcrumbs, crumbLabel } from '../view/breadcrumbs';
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
  type Camera,
  type Vec,
} from '../view/camera';
import { Diagnostics } from './diagnostics';
import { drawLiveStroke, drawStroke, drawStrokesCulled, rectToScreen, renderPreview, strokeBounds } from './render';
import { COLORS, ERASER_RADIUS_PX, WIDTHS_PX, initialBlocks, mergeLoadedStrokes, pageBounds, type Block } from './scene';
import { InkStore, SaveScheduler } from './storage';

const FOCUS_ANIM_MS = 350;
const CRUMB_ANIM_MS = 300;
const SAVE_DEBOUNCE_MS = 800;
/** Screen space reserved for the top bar (crumbs) and the pen panel in focus. */
const TOP_BAR = 64;
const BOTTOM_BAR = 80;
const FOCUS_FILL = 0.92;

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

  private readonly blocks = initialBlocks();
  private pageCam: Camera = IDENTITY;

  /** Block in focus (null on the page). */
  private focus: Block | null = null;
  /** Block drawn from vectors: the focused one, also while the exit animation runs. */
  private vectorBlock: Block | null = null;
  /** Last block that was in focus: target of "Проверить сохранение" outside focus. */
  private lastFocused: Block | null = null;
  private savedPageCam: Camera | null = null;
  private inner: Camera = IDENTITY;
  private crumbs: Breadcrumbs | null = null;
  private anim: Anim | null = null;
  private snapshot: { page: Camera; inner: Camera } | null = null;

  private tool: 'pen' | 'eraser' = 'pen';
  private widthPx: number = WIDTHS_PX[1];
  private color: number = COLORS[0];

  private active: ActiveStroke | null = null;
  /** local → screen camera frozen at pen down */
  private activeCam: Camera = IDENTITY;
  private activeSimulate = false;
  private erasing = false;
  private eraserLast: Vec | null = null;
  private eraserScreen: Vec | null = null;

  private mainDirty = true;
  private activeDirty = false;
  private lastDrawnStrokes = 0;

  private readonly diag = new Diagnostics();
  private diagVisible = false;
  private lastDiagUpdate = 0;
  private store: InkStore | null = null;
  private storeError = '';
  private readonly saver: SaveScheduler;

  constructor() {
    this.mainCtx = this.mainCanvas.getContext('2d', { alpha: false })!;
    // Р-5.3 / step 0: low-latency context for the active stroke (Chromium honours it, Safari ignores it).
    this.activeCtx = this.activeCanvas.getContext('2d', { desynchronized: true })!;
    this.saver = new SaveScheduler(SAVE_DEBOUNCE_MS, (ids) => this.writeBlocks(ids), (e) => {
      this.storeError = `Ошибка сохранения: ${String(e)}`;
    });

    new InputLayer($('work'), {
      onEvent: (e) => this.onInput(e),
      onRaw: (raw, supported) => this.diag.onRaw(raw, supported),
    });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.pageCam = this.overviewCamera();

    this.buildUi();
    const flush = () => void this.saver.flush();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);

    void this.load();
    requestAnimationFrame((t) => this.frame(t));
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
    this.mainDirty = true;
    this.activeDirty = true;
  }

  private overviewCamera(): Camera {
    return fitRect(pageBounds(this.blocks), this.W, this.H, 0.9, PAGE_SCALE);
  }

  private focusCamera(b: Block): Camera {
    const cam = fitRect(b.rect, this.W, this.H - TOP_BAR - BOTTOM_BAR, FOCUS_FILL, PAGE_SCALE);
    return { ...cam, y: cam.y + TOP_BAR };
  }

  /** local → screen camera of the focused block. */
  private canvasCam(): Camera {
    const b = this.vectorBlock ?? this.focus;
    return b ? composeCanvas(this.pageCam, b.rect, this.inner) : this.pageCam;
  }

  // ---------- persistence ----------

  private async load(): Promise<void> {
    try {
      this.store = await InkStore.open();
      const data = await this.store.loadAll();
      for (const b of this.blocks) {
        const bytes = data.get(b.id);
        if (!bytes) continue;
        try {
          const drawn = b.strokes;
          b.strokes = mergeLoadedStrokes(decodeInk(bytes), drawn);
          b.previewDirty = true;
          // Strokes drawn before loading finished were saved (or are pending) without the
          // loaded ones: write the merged list.
          if (drawn.length > 0) this.saver.mark(b.id);
        } catch (e) {
          this.storeError = `Блок ${b.id}: не удалось прочитать .ink (${String(e)})`;
        }
      }
    } catch (e) {
      this.storeError = `IndexedDB недоступна: ${String(e)}`;
    }
    for (const b of this.blocks) this.rebuildPreview(b);
    this.mainDirty = true;
  }

  private async writeBlocks(ids: ReadonlySet<string>): Promise<void> {
    if (!this.store) return;
    const entries = new Map<string, Uint8Array>();
    for (const b of this.blocks) if (ids.has(b.id)) entries.set(b.id, encodeInk(b.strokes));
    await this.store.save(entries);
  }

  private contentChanged(b: Block): void {
    b.previewDirty = true;
    this.saver.mark(b.id);
  }

  private rebuildPreview(b: Block): void {
    b.preview = renderPreview(b.rect, b.strokes, Math.max(2, this.dpr * 1.5));
    b.previewDirty = false;
  }

  // ---------- focus ----------

  private enterFocus(b: Block, now: number): void {
    this.finishAnim();
    this.savedPageCam = this.pageCam;
    this.focus = b;
    this.vectorBlock = b;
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
      if (b.previewDirty) this.rebuildPreview(b);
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
    this.setInner(b ? lerpCamera(a.fromInner, a.toInner, t, b.rect.w, b.rect.h) : a.toInner, now);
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
        this.snapshot = { page: this.pageCam, inner: this.inner };
        break;
      case 'pan':
        if (this.focus) this.setInner(pan(this.inner, e.dx / this.pageCam.scale, e.dy / this.pageCam.scale), now);
        else this.pageCam = pan(this.pageCam, e.dx, e.dy);
        this.mainDirty = true;
        break;
      case 'pinch':
        if (this.focus) {
          const o = this.focus.rect;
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
          if (!rectContains(this.focus.rect, p)) this.exitFocus(now);
        } else {
          const hit = [...this.blocks].reverse().find((b) => rectContains(b.rect, p));
          if (hit) this.enterFocus(hit, now);
        }
        break;
      }
    }
  }

  private toLocal(p: InputPoint): InkPoint {
    const l = toWorld(this.activeCam, p);
    const q: InkPoint = { x: l.x, y: l.y, pressure: p.pressure, t: p.t };
    if (p.tiltX !== undefined) q.tiltX = p.tiltX;
    if (p.tiltY !== undefined) q.tiltY = p.tiltY;
    return q;
  }

  private penDown(points: InputPoint[]): void {
    const b = this.focus;
    const first = points[0]!;
    if (!b || !rectContains(rectToScreen(this.pageCam, b.rect), first)) return; // pen outside the focused canvas
    this.activeCam = this.canvasCam();
    if (this.tool === 'eraser') {
      this.erasing = true;
      this.eraserLast = null;
      this.erase(points);
      return;
    }
    this.activeSimulate = first.pointerType === 'mouse';
    this.active = new ActiveStroke({ tool: Tool.Pen, color: this.color, widthPx: this.widthPx }, this.activeCam.scale);
    this.active.add(points.map((p) => this.toLocal(p)));
    this.activeDirty = true;
  }

  private penMove(points: InputPoint[], predicted: InputPoint[]): void {
    if (this.erasing) {
      this.erase(points);
      return;
    }
    if (!this.active) return;
    this.active.add(points.map((p) => this.toLocal(p)));
    this.active.predict(predicted.map((p) => this.toLocal(p)));
    this.activeDirty = true;
  }

  private penUp(): void {
    if (this.erasing) {
      this.erasing = false;
      this.eraserScreen = null;
      this.activeDirty = true;
      return;
    }
    const b = this.focus;
    const stroke = this.active?.finish();
    this.active = null;
    this.activeDirty = true;
    if (!b || !stroke) return;
    b.strokes.push(stroke);
    this.contentChanged(b);
    if (!this.mainDirty) {
      // Move the finished stroke to the main layer without redrawing the rest.
      const ctx = this.mainCtx;
      const clip = rectToScreen(this.pageCam, b.rect);
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(clip.x, clip.y, clip.w, clip.h);
      ctx.clip();
      drawStroke(ctx, stroke, this.activeCam);
      ctx.restore();
    }
  }

  private cancelPen(): void {
    this.active = null;
    this.erasing = false;
    this.eraserScreen = null;
    this.activeDirty = true;
  }

  private erase(points: InputPoint[]): void {
    const b = this.focus;
    if (!b) return;
    const radius = ERASER_RADIUS_PX / this.activeCam.scale;
    let removed = false;
    for (const sp of points) {
      const p = toWorld(this.activeCam, sp);
      const samples = this.eraserLast ? sampleSegment(this.eraserLast.x, this.eraserLast.y, p.x, p.y, radius) : [[p.x, p.y] as [number, number]];
      for (const [x, y] of samples) {
        const probe = { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius };
        const keep = b.strokes.filter((s) => !(bboxIntersects(strokeBounds(s), probe) && eraserHits(s, x, y, radius)));
        if (keep.length !== b.strokes.length) {
          b.strokes = keep;
          removed = true;
        }
      }
      this.eraserLast = p;
      this.eraserScreen = sp;
    }
    this.activeDirty = true;
    if (removed) {
      this.contentChanged(b);
      this.mainDirty = true;
    }
  }

  // ---------- rendering ----------

  private frame(_t: number): void {
    const now = performance.now();
    this.diag.onFrame(now);
    this.stepAnim(now);
    if (this.crumbs && !this.anim && this.crumbs.tick(now)) this.renderCrumbs();
    if (this.mainDirty) this.renderMain();
    if (this.activeDirty) this.renderActive();
    if (this.diagVisible && now - this.lastDiagUpdate > 200) {
      this.lastDiagUpdate = now;
      this.renderDiag(now);
    }
    requestAnimationFrame((t) => this.frame(t));
  }

  private renderMain(): void {
    this.mainDirty = false;
    const ctx = this.mainCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#e9ecf1';
    ctx.fillRect(0, 0, this.W, this.H);
    this.drawGrid(ctx);
    this.lastDrawnStrokes = 0;
    for (const b of this.blocks) {
      const r = rectToScreen(this.pageCam, b.rect);
      if (r.x > this.W || r.y > this.H || r.x + r.w < 0 || r.y + r.h < 0) continue;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      if (b === this.vectorBlock) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.clip();
        const clip = {
          x: Math.max(0, r.x),
          y: Math.max(0, r.y),
          w: Math.min(this.W, r.x + r.w) - Math.max(0, r.x),
          h: Math.min(this.H, r.y + r.h) - Math.max(0, r.y),
        };
        this.lastDrawnStrokes = drawStrokesCulled(ctx, b.strokes, composeCanvas(this.pageCam, b.rect, this.inner), clip);
        ctx.restore();
      } else if (b.preview && b.strokes.length > 0) {
        ctx.drawImage(b.preview, r.x, r.y, r.w, r.h);
      }
      ctx.strokeStyle = '#b7bfcc';
      ctx.lineWidth = 1;
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    }
    if (this.focus) {
      const r = rectToScreen(this.pageCam, this.focus.rect);
      ctx.beginPath();
      ctx.rect(0, 0, this.W, this.H);
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = 'rgba(30, 35, 45, 0.45)';
      ctx.fill('evenodd');
      ctx.strokeStyle = '#2f7df6';
      ctx.lineWidth = 3;
      ctx.strokeRect(r.x - 1.5, r.y - 1.5, r.w + 3, r.h + 3);
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const step = 50;
    const px = step * this.pageCam.scale;
    if (px < 12) return;
    const o = toWorld(this.pageCam, { x: 0, y: 0 });
    ctx.strokeStyle = '#dde1e8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = Math.floor(o.x / step) * step; ; gx += step) {
      const sx = toScreen(this.pageCam, { x: gx, y: 0 }).x;
      if (sx > this.W) break;
      ctx.moveTo(Math.round(sx) + 0.5, 0);
      ctx.lineTo(Math.round(sx) + 0.5, this.H);
    }
    for (let gy = Math.floor(o.y / step) * step; ; gy += step) {
      const sy = toScreen(this.pageCam, { x: 0, y: gy }).y;
      if (sy > this.H) break;
      ctx.moveTo(0, Math.round(sy) + 0.5);
      ctx.lineTo(this.W, Math.round(sy) + 0.5);
    }
    ctx.stroke();
  }

  private renderActive(): void {
    this.activeDirty = false;
    const ctx = this.activeCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    const b = this.focus;
    if (!b) return;
    const r = rectToScreen(this.pageCam, b.rect);
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    if (this.active) {
      const pts = this.active.renderPoints().map((p) => ({ ...p, ...toScreen(this.activeCam, p) }));
      drawLiveStroke(ctx, pts, this.active.style.widthPx, this.active.style.color, this.activeSimulate);
    }
    if (this.erasing && this.eraserScreen) {
      ctx.beginPath();
      ctx.arc(this.eraserScreen.x, this.eraserScreen.y, ERASER_RADIUS_PX, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(60,60,60,0.8)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- UI ----------

  private buildUi(): void {
    $('exit').addEventListener('click', () => this.exitFocus(performance.now()));

    const bar = $('penbar');
    const mk = (label: string, cls: string, onClick: () => void, style = ''): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.className = cls;
      btn.innerHTML = label;
      if (style) btn.setAttribute('style', style);
      btn.addEventListener('click', () => {
        onClick();
        this.updateUi();
      });
      bar.appendChild(btn);
      return btn;
    };
    mk('Перо', 'tool', () => (this.tool = 'pen')).dataset.tool = 'pen';
    mk('Ластик', 'tool', () => (this.tool = 'eraser')).dataset.tool = 'eraser';
    for (const w of WIDTHS_PX) {
      mk(`<span class="dot" style="width:${w + 4}px;height:${w + 4}px"></span>`, 'width', () => {
        this.widthPx = w;
        this.tool = 'pen';
      }).dataset.width = String(w);
    }
    for (const c of COLORS) {
      const css = `#${(c >>> 8).toString(16).padStart(6, '0')}`;
      mk('', 'color', () => {
        this.color = c;
        this.tool = 'pen';
      }, `background:${css}`).dataset.color = String(c);
    }

    $('diag-toggle').addEventListener('click', () => {
      this.diagVisible = !this.diagVisible;
      $('diag').classList.toggle('hidden', !this.diagVisible);
      if (this.diagVisible) this.renderDiag(performance.now());
    });
    $('check-save').addEventListener('click', () => this.checkSave());
    $('clear-data').addEventListener('click', () => void this.clearData());
    this.updateUi();
  }

  private updateUi(): void {
    const inFocus = this.focus !== null;
    $('penbar').classList.toggle('hidden', !inFocus);
    $('exit').classList.toggle('hidden', !inFocus);
    $('crumbs').classList.toggle('hidden', !inFocus);
    $('hint').classList.toggle('hidden', inFocus);
    for (const btn of $('penbar').querySelectorAll<HTMLButtonElement>('button')) {
      const d = btn.dataset;
      const on =
        (d.tool !== undefined && d.tool === this.tool) ||
        (d.width !== undefined && Number(d.width) === this.widthPx) ||
        (d.color !== undefined && Number(d.color) === this.color);
      btn.classList.toggle('on', on);
    }
    this.renderCrumbs();
  }

  private renderCrumbs(): void {
    const el = $('crumbs');
    el.textContent = '';
    if (!this.crumbs) return;
    this.crumbs.crumbs.forEach((c, i) => {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'sep';
        sep.textContent = '›';
        el.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.textContent = crumbLabel(c.scale);
      btn.addEventListener('click', () => {
        const now = performance.now();
        if (i === 0) this.exitFocus(now); // М-8: crumb ×1 leaves focus
        else {
          this.finishAnim();
          this.startAnim(now, CRUMB_ANIM_MS, this.pageCam, c.camera);
        }
      });
      el.appendChild(btn);
    });
  }

  private renderDiag(now: number): void {
    const d = this.diag;
    const f = (v: number | undefined, digits = 2) => (v === undefined || Number.isNaN(v) ? '—' : v.toFixed(digits));
    const e2f = d.eventToFrameSummary();
    const block = this.focus ?? this.vectorBlock;
    const lines = [
      `Указатель: ${d.pointerType}`,
      `Давление: ${f(d.pressure, 3)}   Наклон X/Y: ${f(d.tiltX, 0)} / ${f(d.tiltY, 0)}`,
      `getCoalescedEvents: ${d.coalescedSupported ? 'есть' : 'нет'}   coalesced/событие: ${f(d.avgCoalesced(), 2)}`,
      `События пера: ${d.penRate(now)} /с`,
      `Событие → кадр: среднее ${f(e2f.mean, 1)} мс, p95 ${f(e2f.p95, 1)} мс (n=${e2f.n})`,
      `FPS: ${d.fps(now)}`,
      `Масштаб страницы: ×${f(this.pageCam.scale, 3)}` + (block ? `   внутри блока: ×${f(this.inner.scale, 2)}` : ''),
      block ? `Штрихов в блоке: ${block.strokes.length}, отрисовано в кадре: ${this.lastDrawnStrokes}` : 'Не в фокусе',
      `Несохранённые изменения: ${this.saver.hasPending ? 'да' : 'нет'}`,
    ];
    if (this.storeError) lines.push(this.storeError);
    $('diag-text').textContent = lines.join('\n');
  }

  private checkSave(): void {
    const out = $('check-result');
    const b = this.focus ?? this.lastFocused;
    if (!b) {
      out.textContent = 'Сначала войдите в фокус блока и нарисуйте штрихи.';
      return;
    }
    if (b.strokes.length === 0) {
      out.textContent = `Блок ${b.id}: штрихов нет.`;
      return;
    }
    try {
      const r = checkRoundTrip(b.strokes);
      const steps = b.strokes.map((s) => Math.log2(s.quantStep));
      const ok = r.maxDeviationSteps <= 0.5;
      out.textContent = [
        `Блок ${b.id}: штрихов ${r.strokes}, точек ${r.points}, ${r.bytes} байт`,
        `quantStep: от 2^${Math.min(...steps)} до 2^${Math.max(...steps)}`,
        `Макс. отклонение: ${r.maxDeviationSteps.toFixed(4)} quantStep — ${ok ? 'OK (≤ 0.5)' : 'ПРЕВЫШЕНО (> 0.5)'}`,
      ].join('\n');
    } catch (e) {
      out.textContent = `Ошибка: ${String(e)}`;
    }
  }

  private async clearData(): Promise<void> {
    if (!confirm('Удалить все штрихи во всех блоках? Отменить нельзя.')) return;
    this.saver.cancel();
    this.cancelPen();
    for (const b of this.blocks) {
      b.strokes = [];
      this.rebuildPreview(b);
    }
    this.mainDirty = true;
    try {
      await this.store?.clear();
      $('check-result').textContent = 'Данные очищены.';
    } catch (e) {
      $('check-result').textContent = `Не удалось очистить: ${String(e)}`;
    }
  }
}
