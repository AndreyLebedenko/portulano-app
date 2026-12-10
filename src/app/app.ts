// Page app: cameras, focus mode, input routing, undo/redo and the frame loop.
// Rendering of the page is in pageView.ts, previews in previews.ts, panels in
// toolbars.ts, the minimap in minimapView.ts, loading/saving in session.ts, pen
// gestures in penTools.ts / selectTool.ts / lassoTool.ts (in canvas focus and, for annotations, on the page), text focus and its input
// zone in textFocus.ts, the keyboard of a text block in keyboardInput.ts, copy and paste of blocks and of
// the strokes of the lasso (of a canvas or of the page) in clipboardController.ts, the finger tap that picks "Выбор"
// in tapSelect.ts; logic lives in the pure modules (model/, view/, ink/, input/). The words are in i18n/
// (picking the other language: languageSwitch.ts).

import { lang, storeLanguage, t } from '../i18n';
import type { Stroke } from '../ink/stroke';
import { InputLayer } from '../input/dom';
import type { InputEvent, InputPoint } from '../input/types';
import { STROKE_KIND } from '../model/canvasItems';
import type { CanvasObject } from '../model/canvasObject';
import { createBlock, createText } from '../model/edits';
import { MAX_PAGE_SIDE } from '../model/growth';
import { Histories, type Command } from '../model/history';
import { NEW_CANVAS_H, NEW_CANVAS_W } from '../model/migrate';
import type { Block } from '../model/page';
import { Breadcrumbs } from '../view/breadcrumbs';
import {
  CANVAS_SCALE,
  IDENTITY,
  PAGE_SCALE,
  composeCanvas,
  pan,
  pinch,
  screenToBlock,
  toWorld,
  visibleWorld,
  type Camera,
  type Vec,
} from '../view/camera';
import { focusMotion, type Motion } from '../view/focusMotion';
import { ZONE_H, focusFrame, freeArea, localArea, revealEnd, scrollText, textFocusFrame, workArea, zoneRect, type Insets } from '../view/layout';
import { MINIMAP_MAX_H, centerOn } from '../view/minimap';
import { ClipboardController } from './clipboardController';
import { ClipboardStore } from './clipboardStore';
import { Diagnostics } from './diagnostics';
import { DiagPanel } from './diagPanel';
import { KeyboardController } from './keyboardInput';
import { LanguageSwitch, type SwitchHost } from './languageSwitch';
import { LassoTool, type LassoSheet } from './lassoTool';
import type { ClipboardHost } from './clipboardController';
import { MinimapView } from './minimapView';
import { overviewCamera, renderPage } from './pageView';
import { drawFinishedInWindow, focusGeometry, focusPenGesture } from './focusView';
import { CONSUMED, EraseGesture, InkGesture, gestureAfterCommand, type PenGesture } from './penTools';
import { rectDistance } from './previewPlan';
import { PreviewManager } from './previews';
import type { TransferHost } from './pageTransfer';
import { SelectTool, type SelectHost } from './selectTool';
import { browserClipboard } from './systemClipboard';
import { PageSession, openTestPage, openUserPage } from './session';
import { PageStore } from './storage';
import { shortcutKey } from './shortcuts';
import { ShowPult } from './showPult';
import { ShowUi, createShowControl } from './showUi';
import { FrameTaker, type SnapshotScene } from './snapshot';
import { TapSelect, type TapSelectHost } from './tapSelect';
import { TextFocus } from './textFocus';
import { Toast, Toolbars, initialTools, renderCrumbs } from './toolbars';

const FOCUS_ANIM_MS = 350;
const CRUMB_ANIM_MS = 300;
/** Screen space reserved for the top bar (crumbs); the bottom toolbar and the column at the right are measured. */
const TOP_BAR = 64;
/** Smallest distance of the column from the top of the screen, px. */
const COLUMN_TOP = 8;
/** Gap between the pult of a show and a block framed below it, px. */
const PULT_GAP = 8;
const FOCUS_FILL = 0.92;
/** Preview building gets the rest of this much of each frame (at least MIN_SLICE_MS). */
const FRAME_WORK_MS = 8;
const MIN_SLICE_MS = 2;
/** The largest page, in the words of the current language. */
const ceilingText = () => t.page.ceiling(MAX_PAGE_SIDE);
/** Open dialogs (the key of the relay, the menu of the show, its QR code): their keys are theirs. */
const DIALOGS = '.key-dialog, .show-menu, .qr-screen, .tool-menu:not(.hidden)';

interface Anim extends Motion {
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
  /** Screen strips of the top bar, the bottom toolbar and the column at the right (measured). */
  private bars: Insets = { top: TOP_BAR, bottom: 80, right: 0 };
  /** Where a block in focus must start to be clear of the pult of a show (measured; 0 without a show). */
  private pultBottom = 0;
  private showLive = false;
  /** The pult came or went while the pen was drawing: the block in focus is placed anew once the stroke is over. */
  private placeDue = false;
  /** The user moved the page camera; until then a resize re-fits the overview. */
  private camTouched = false;

  /** Block in focus (null on the page). */
  private focus: Block | null = null;
  /** Block drawn from vectors: the focused one, also while the exit animation runs. */
  private vectorBlock: Block | null = null;
  /** Canvas that left focus: drawn as vectors until its new preview is ready. */
  private keepVector: CanvasObject | null = null;
  /** Last block that was in focus: target of "Проверить сохранение" outside focus. */
  private lastFocused: Block | null = null;
  private savedPageCam: Camera | null = null;
  private inner: Camera = IDENTITY;
  /** Opacity of the focus layer (focusView.ts): 0 on the page, 1 in focus. */
  private mix = 0;
  private crumbs: Breadcrumbs | null = null;
  private anim: Anim | null = null;
  /** Pointer events of the work area; its palm rejection also guards the send button of the pult. */
  private input!: InputLayer;
  private snapshot: { page: Camera; inner: Camera } | null = null;

  private readonly toolbars: Toolbars;
  /** What the pen is doing right now (null: pen up). */
  private gesture: PenGesture | null = null;
  /** Undo/redo of the current page (session memory only, Р-6.10). */
  private readonly histories = new Histories();
  private readonly host: SelectHost = this.makeHost();
  private readonly select = new SelectTool(this.host, $('selbar'), {
    copy: () => this.clipboard.copy(),
    cut: () => this.clipboard.cut(),
    duplicate: () => this.clipboard.duplicate(),
  });
  /** Copy, cut, duplicate and paste of blocks (step 10.1) and of lasso strokes (10.2); its record is kept on the device. */
  private readonly clipboard = new ClipboardController(this.makeClipboardHost(), new ClipboardStore(() => PageStore.open()), {
    system: browserClipboard(),
    now: () => Date.now(),
  });
  private readonly lasso = new LassoTool(
    this.host,
    $('lassobar'),
    {
      copy: () => this.clipboard.copy(),
      cut: () => this.clipboard.cut(),
      duplicate: () => this.clipboard.duplicate(),
      toCanvas: () => this.toNewCanvas(),
    },
    () => freeArea(this.W, this.H, this.bars),
  );
  private readonly text = new TextFocus(
    this.host,
    () => zoneRect(this.W, this.H, this.bars),
    (_o, line) => (this.pageCam = revealEnd(this.pageCam, line, this.H, this.bars, this.zoneH())),
    () => this.refreshButtons(),
  );
  /** A finger tap on the page: "Выбор" on a block, back to the tool of before on empty space. */
  private readonly tapSelect = new TapSelect(this.makeTapSelectHost());
  /** The hidden field of the keyboard (step 3.5): an external keyboard types at once, the "Клавиатура" button raises the on-screen one. */
  private readonly keyboard = new KeyboardController({
    target: this.text,
    layout: (open, height) => this.keyboardLayout(open, height),
    keepFocus: [$('work'), $('textbar'), $('column'), $('menu'), $('menu-backdrop'), $('show-pult')],
  });

  private readonly previews = new PreviewManager();
  private previewVersion = 0;
  /** The frames of "Показать": the screenshot of the content on the screen (snapshot.ts); redraws the screen after it only to free outline caches. */
  private readonly frames = new FrameTaker(
    () => this.snapshotScene(),
    (m) => this.toast(m),
    () => (this.mainDirty = true),
  );
  /** The pult of a show: holding its button is the only way a frame goes to the viewers. */
  private readonly pult = new ShowPult({
    root: $('show-pult'),
    touchAllowed: (t) => this.input.processor.palm.touchAllowed(t),
    send: () => {
      if (!this.languageSwitch.active) void this.showControl.sendFrame(); // the app is about to restart
    },
    open: () => this.showControl.open(),
    toast: (m) => this.toast(m),
  });
  private readonly showControl = createShowControl(
    new ShowUi({
      pult: this.pult,
      forget: $('forget-key') as HTMLButtonElement,
      toast: (m) => this.toast(m),
      live: (v) => this.showLiveChanged(v),
      dialogClosed: () => this.keyboard.reclaim(),
    }),
    this.frames,
  );
  private readonly minimap: MinimapView;
  private mainDirty = true;
  private activeDirty = false;
  private lastFocusStrokes = 0;
  private lastAnnotationStrokes = 0;

  /** The other language of "Меню": saves everything and restarts the app with it. */
  private readonly languageSwitch = new LanguageSwitch(this.makeSwitchHost());
  /** How many toasts were shown (a refusal while the writing is being ended shows one). */
  private toasts = 0;

  private readonly diag = new Diagnostics();
  private deviceId = '—';
  private errors: string[] = [];
  private readonly toaster = new Toast($('toast'));
  /** Extra diagnostics lines (version, offline shell, storage) supplied from outside. */
  diagExtra: () => string[] = () => [];

  constructor() {
    this.mainCtx = this.mainCanvas.getContext('2d', { alpha: false })!;
    // Р-5.3 / step 0: low-latency context for the active stroke (Chromium honours it, Safari ignores it).
    this.activeCtx = this.activeCanvas.getContext('2d', { desynchronized: true })!;

    this.input = new InputLayer($('work'), {
      onEvent: (e) => this.onInput(e),
      onRaw: (raw, supported) => this.diag.onRaw(raw, supported),
    });
    this.minimap = new MinimapView($('minimap') as HTMLCanvasElement, (p) => {
      this.finishAnim();
      this.camTouched = true;
      this.pageCam = centerOn(this.pageCam, p, this.W, this.H);
      this.mainDirty = true;
    });
    const panels = {
      column: $('column'),
      penbar: $('penbar'),
      pagebar: $('pagebar'),
      textbar: $('textbar'),
      stylebar: $('stylebar'),
      menu: $('menu'),
      backdrop: $('menu-backdrop'),
    };
    this.toolbars = new Toolbars(initialTools(), panels, () => this.toolsChanged(), {
      undo: () => this.undoRedo(false),
      redo: () => this.undoRedo(true),
      deleteWord: () => this.text.deleteSelected(),
      copy: () => this.clipboard.copy(),
      cut: () => this.clipboard.cut(),
      duplicate: () => this.clipboard.duplicate(),
      keyboard: () => this.keyboard.toggle(),
      selectAll: () => this.selectAll(),
      paste: () => this.clipboard.paste(),
      exit: () => this.exitFocus(performance.now()),
      diagnostics: () => this.diagPanel.open(),
      show: () => this.showControl.open(),
      language: () => void this.languageSwitch.switchTo(lang === 'ru' ? 'en' : 'ru'),
    });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    // Cmd/Ctrl + C, X, V, D of an external keyboard (outside focus, in canvas focus and in text focus, where they come from the keyboard field of the block, step 10.3),
    // and Cmd/Ctrl + A while the lasso is the tool (shortcuts.ts).
    document.addEventListener('keydown', (e) =>
      shortcutKey(e, {
        dialogOpen: () => this.languageSwitch.active || document.querySelector(DIALOGS) !== null,
        isTypingField: (t) => this.keyboard.owns(t),
        lassoOn: () => this.lassoSheet() !== null,
        selectAll: () => this.selectAll(),
        clipboard: (k) => void this.clipboard.key(k),
      }),
    );
    void this.clipboard.load().then(() => this.refreshButtons());
    this.buildUi();
    const flush = () => {
      this.text.finishTyping(); // a word still being typed is saved too
      void this.session?.flush();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      this.pult.abort(); // a hold of the send button does not carry over
      flush();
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
    if (this.focus?.kind === 'text') this.text.revealCursor();
    this.mainDirty = true;
    this.activeDirty = true;
  }

  private overviewCamera(): Camera {
    return this.page ? overviewCamera(this.page, this.W, this.H) : IDENTITY;
  }

  /** After UI changes and resizes: the bottom toolbar may have 1 or 2 rows, the column is put anew. */
  private measureBars(): void {
    // The column stays below the minimap (outside focus) and above the input zone and its panel (text focus).
    const ceiling = this.focus ? COLUMN_TOP : $('minimap').getBoundingClientRect().top + MINIMAP_MAX_H + COLUMN_TOP;
    const bottom = this.toolbars.bottomInset(this.H);
    const floor = this.focus?.kind === 'text' ? bottom + this.zoneH() : 0;
    const right = this.toolbars.layoutColumn(this.W, this.H, ceiling, floor);
    this.bars = { top: TOP_BAR, bottom, right };
    const pult = $('show-pult').getBoundingClientRect();
    this.pultBottom = pult.height > 0 ? pult.top + pult.height + PULT_GAP : 0;
    // The panels of style.css keep off the column, the toast stands above the bottom toolbar (1 or 2 rows), as does the style panel.
    document.documentElement.style.setProperty('--column-inset', `${right}px`);
    document.documentElement.style.setProperty('--bar-inset', `${bottom}px`);
    $('stylebar').style.bottom = `${bottom}px`;
  }

  /** Height the input zone takes now: none while the on-screen keyboard is open (the zone is hidden). */
  private zoneH(): number {
    return this.text.zoneIsHidden ? 0 : ZONE_H;
  }

  /** The on-screen keyboard opened, changed height or closed: the panel goes above it, the zone hides, the cursor stays in view. */
  private keyboardLayout(open: boolean, height: number): void {
    document.documentElement.style.setProperty('--kb', `${open ? height : 0}px`);
    this.text.setZoneHidden(open);
    const right = this.bars.right;
    this.measureBars();
    const b = this.focus;
    if (b?.kind === 'text') {
      if (this.bars.right !== right) this.pageCam = this.focusCamera(b); // a low screen: the column took more columns
      this.pageCam = scrollText(this.pageCam, b.bounds, 0, this.H, this.framingBars(), this.zoneH());
      this.text.revealCursor();
    }
    this.refreshButtons();
    this.mainDirty = true;
  }

  private focusCamera(b: Block): Camera {
    if (b.kind === 'text') return textFocusFrame(b.bounds, this.W, this.H, this.framingBars(), PAGE_SCALE, this.zoneH());
    return focusFrame(b.bounds, this.W, this.H, this.framingBars(), FOCUS_FILL, PAGE_SCALE);
  }

  /** The insets for placing the block in focus: during a show it starts below the pult. The work area (and so the frame) stays as `bars` say. */
  private framingBars(): Insets {
    return this.pultBottom > this.bars.top ? { ...this.bars, top: this.pultBottom } : this.bars;
  }

  /** The pult came or went: a block in focus is placed anew. */
  private showLiveChanged(live: boolean): void {
    if (live === this.showLive) return;
    this.showLive = live;
    this.measureBars();
    this.placeDue = true;
    this.placeFocus();
  }

  /**
   * Carries out a due placing of the block in focus, but never under a pen that is drawing: then it stays
   * due, and the next frame without a gesture does it — however the gesture ended (pen up, undo, a command…).
   */
  private placeFocus(): void {
    if (!this.placeDue || this.gesture) return;
    this.placeDue = false;
    const b = this.focus;
    if (!b) return;
    this.finishAnim();
    this.pageCam = this.focusCamera(b);
    if (b.kind === 'text') this.text.revealCursor();
    this.mainDirty = true;
  }

  /** What the screen shows now, read-only: the frame of "Показать" is drawn from it anew (never copied from the screen canvas). */
  private snapshotScene(): SnapshotScene | null {
    const page = this.page;
    if (!page) return null;
    const text = this.focus?.kind === 'text';
    return {
      mode: text ? 'text' : this.focus ? 'canvas' : 'page',
      page,
      pageCam: this.pageCam,
      inner: this.inner,
      vectorObj: this.vectorBlock,
      mix: this.mix,
      W: this.W,
      H: this.H,
      dpr: this.dpr,
      bars: this.bars,
      zoneH: text ? this.zoneH() : 0,
      previews: this.previews,
    };
  }

  private focusGeometry(b: Block) {
    return focusGeometry(this.pageCam, b.bounds, this.inner, this.W, this.H, this.bars);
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
    if (r.origin === 'migrated') this.toast(t.page.migrated);
  }

  /** For .wbpage export/import (pageTransfer.ts). */
  transferHost(): TransferHost {
    return {
      flushedPage: async () => (this.text.flush(), await this.session?.flush(), this.page), // the unfinished word too
      userPage: () => this.userSession?.page ?? null,
      flushUser: async () => (this.text.flush(), await this.userSession?.flush()),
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
    const prefix = t.page.saveErrorPrefix;
    this.errors = [...this.errors.filter((m) => !m.startsWith(prefix)), `${prefix}: ${String(e)}`];
  }

  private setSession(s: PageSession): void {
    this.cancelPen();
    this.keyboard.exit();
    this.text.exit(); // the unfinished word goes into the page being left, which is saved
    void this.session?.flush();
    this.session = s;
    this.previews.clear();
    this.histories.clear();
    this.select.clear();
    this.lasso.clear();
    this.focus = this.vectorBlock = this.keepVector = this.lastFocused = null;
    this.crumbs = null;
    this.anim = null;
    this.mix = 0;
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
          (text) => ($('check-result').textContent = $('hint').textContent = text),
        );
        this.errors = [...this.errors, ...r.errors];
        this.setSession(r.session);
        $('check-result').textContent = t.page.testOpened(t.page.testTitle, r.session.page.live.length);
      }
    } finally {
      this.busy = false;
      btn.disabled = false;
      this.updateUi();
    }
  }

  // ---------- focus ----------

  private enterFocus(b: Block, now: number): void {
    this.placeDue = false; // entering places the block as things are now
    this.finishAnim();
    this.camTouched = true;
    this.cancelPen();
    this.select.clear();
    this.lasso.clear();
    this.savedPageCam = this.pageCam;
    this.focus = b;
    this.vectorBlock = b;
    this.keepVector = null;
    this.lastFocused = b;
    this.inner = IDENTITY;
    if (b.kind === 'text') {
      this.text.enter(b);
      this.keyboard.enter();
    }
    this.crumbs = new Breadcrumbs(IDENTITY, now);
    this.updateUi(); // shows the pen panel first: its height is measured for the frame
    this.startAnim(now, FOCUS_ANIM_MS, this.focusCamera(b), IDENTITY, 1);
  }

  private exitFocus(now: number): void {
    const b = this.focus;
    if (!b) return;
    this.finishAnim();
    this.cancelPen();
    this.lasso.clear();
    this.keyboard.exit(); // the typed word ends, the on-screen keyboard closes, the zone comes back
    this.text.exit(); // a word still in the zone is inserted
    this.focus = null;
    this.crumbs = null;
    this.startAnim(now, FOCUS_ANIM_MS, this.savedPageCam ?? this.overviewCamera(), IDENTITY, 0, () => {
      this.vectorBlock = null;
      this.keepVector = b.kind === 'canvas' ? b : null; // vectors until the preview of the new content is ready
    });
    this.updateUi();
  }

  private startAnim(now: number, dur: number, toPage: Camera, toInner: Camera, toMix: number, done?: () => void): void {
    this.anim = { start: now, dur, fromPage: this.pageCam, toPage, fromInner: this.inner, toInner, fromMix: this.mix, toMix, done };
  }

  private stepAnim(now: number): void {
    const a = this.anim;
    if (!a) return;
    const m = focusMotion(a, now, this.W, this.H, this.vectorBlock?.bounds ?? null);
    this.pageCam = m.page;
    this.mix = m.mix;
    this.setInner(m.inner, now);
    if (m.done) {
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
    if (!this.session || this.languageSwitch.active) return; // page not loaded yet, or the app is restarting
    const now = performance.now();
    switch (e.type) {
      case 'penDown':
        this.pult.penDown(); // a finger holding the send button is the resting hand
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
        if (this.focus?.kind === 'text') this.pageCam = scrollText(this.pageCam, this.focus.bounds, e.dy, this.H, this.framingBars(), this.zoneH());
        else if (this.focus) this.setInner(pan(this.inner, e.dx / this.pageCam.scale, e.dy / this.pageCam.scale), now);
        else this.pageCam = pan(this.pageCam, e.dx, e.dy);
        this.mainDirty = true;
        break;
      case 'pinch':
        if (this.focus?.kind === 'text') break; // text focus: no zoom (one line height for the app)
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
      case 'tap':
        this.tapSelect.input(e);
        break;
      case 'doubleTap':
        // Outside focus a block is entered. Canvas focus: the whole work area is the canvas, double-tap does nothing; text focus: outside the block and zone it leaves.
        if (!this.tapSelect.input(e) && this.text.exitsOnDoubleTap(e, this.pageCam)) this.exitFocus(now);
        break;
    }
  }

  private penDown(points: InputPoint[]): void {
    this.toolbars.closeStyle(); // the pen is on the sheet: the style panel goes, the stroke is drawn
    const first = points[0]!;
    const tools = this.toolbars.state;
    const b = this.focus;
    this.activeDirty = true;
    if (b?.kind === 'text') return void (this.gesture = this.text.down(points));
    if (b) {
      this.gesture = focusPenGesture(this.host, this.lasso, tools, b, this.focusGeometry(b), points);
      return;
    }
    if (tools.pageTool === 'select') {
      this.gesture = this.select.down(first);
      return;
    }
    if (tools.pageTool === 'newCanvas' || tools.pageTool === 'newText') return this.newBlock(toWorld(this.pageCam, first), tools.pageTool === 'newText');
    if (this.session!.page.annotations.broken) return this.refuse(t.refuse.annotationsReadOnly);
    if (tools.pageTool === 'lasso') {
      this.gesture = this.lasso.down(first, this.session!.page.annotations, this.pageCam);
      return;
    }
    this.gesture =
      tools.pageTool === 'eraser'
        ? new EraseGesture(this.host, 'annotations', this.pageCam, points)
        : new InkGesture(this.host, 'annotations', this.pageCam, { color: tools.annColor, widthPx: tools.annWidth }, points);
  }

  // ---------- lasso: "Выделить всё", "В новый canvas" ----------

  /** The sheet the lasso works on now: the canvas in focus, or outside focus the annotations of the page; null when the lasso is not the tool. */
  private lassoSheet(): LassoSheet | null {
    const page = this.page;
    const tools = this.toolbars.state;
    if (!page) return null;
    if (this.focus) return this.focus.kind === 'canvas' && tools.focusTool === 'lasso' ? this.focus : null;
    return tools.pageTool === 'lasso' ? page.annotations : null;
  }

  /** "Выделить всё": every stroke of the sheet, those off the screen too. */
  private selectAll(): void {
    const sheet = this.lassoSheet();
    if (!sheet) return;
    this.cancelPen();
    if (sheet.broken) return this.toast(this.focus ? t.refuse.blockReadOnly : t.refuse.annotationsReadOnly);
    this.lasso.select(sheet, sheet.strokes);
  }

  /** "В новый canvas": the new block is selected with "Выбор", as after a paste. */
  private toNewCanvas(): void {
    const obj = this.lasso.toNewCanvas();
    if (!obj) return;
    this.tapSelect.switchTo('select');
    this.select.select(obj);
    this.keepVector = obj; // vectors until its first preview, so the strokes do not blink out
    this.updateUi();
  }

  private refuse(msg: string): void {
    this.gesture = CONSUMED;
    this.toast(msg);
  }

  private newBlock(c: Vec, text: boolean): void {
    const page = this.session!.page;
    const created = text ? createText(page, c) : createBlock(page, { x: c.x - NEW_CANVAS_W / 2, y: c.y - NEW_CANVAS_H / 2, w: NEW_CANVAS_W, h: NEW_CANVAS_H });
    this.gesture = CONSUMED;
    if (!created) return this.toast(t.refuse.notHere(ceilingText()));
    this.tapSelect.switchTo('quickPen');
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
      get ceilingText() {
        return ceilingText();
      },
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

  private makeTapSelectHost(): TapSelectHost {
    const app = this;
    return {
      get tools() {
        return app.toolbars.state;
      },
      get select() {
        return app.select;
      },
      get lasso() {
        return app.lasso;
      },
      get page() {
        return app.page;
      },
      get pageCam() {
        return app.pageCam;
      },
      get inFocus() {
        return app.focus !== null;
      },
      enterFocus: (o) => app.enterFocus(o, performance.now()),
      changed: () => app.updateUi(),
    };
  }

  private makeClipboardHost(): ClipboardHost {
    const app = this;
    return {
      page: () => app.page,
      focusKind: () => app.focus?.kind === 'text' ? 'text' : app.focus ? 'canvas' : 'page',
      selected: () => app.select.selected,
      view: () => {
        const a = freeArea(app.W, app.H, app.bars);
        const p = toWorld(app.pageCam, { x: a.x, y: a.y });
        return { x: p.x, y: p.y, w: a.w / app.pageCam.scale, h: a.h / app.pageCam.scale };
      },
      finishPen: () => {
        app.gesture = gestureAfterCommand(app.gesture);
        app.activeDirty = true;
      },
      deleteSelected: () => app.select.deleteSelected(),
      record: (cmd, scope) => app.record(cmd, scope),
      showPasted: (objs) => {
        app.tapSelect.switchTo('select'); // the pasted block is selected and can be dragged at once
        app.select.select(objs[objs.length - 1] ?? null);
        app.updateUi();
      },
      canvas: () => (app.focus?.kind === 'canvas' ? app.focus : null),
      itemSelection: () => {
        const s = app.lasso.selection;
        return s && s.obj === (app.focus ?? app.page?.annotations) ? { obj: s.obj, groups: [{ kind: STROKE_KIND, items: s.strokes }] } : null;
      },
      sheetView: () => {
        const cam = app.focus ? app.canvasCam() : app.pageCam;
        return { view: localArea(cam, freeArea(app.W, app.H, app.bars)), scale: cam.scale };
      },
      deleteItems: () => app.lasso.deleteSelected(),
      showPastedItems: (sheet, groups) => {
        // The pasted strokes are selected and can be dragged at once.
        if (app.focus) app.toolbars.state.focusTool = 'lasso';
        else app.tapSelect.switchTo('lasso');
        app.lasso.select(sheet, groups.filter((g) => g.kind === STROKE_KIND).flatMap((g) => g.items as Stroke[]));
        app.updateUi();
      },
      text: () => {
        const o = app.text.block;
        return app.focus?.kind === 'text' && o ? { obj: o, selected: app.text.selectedIndex, selectedByBuffer: app.text.selectedByBuffer, cursor: app.text.cursorIndex } : null;
      },
      settleText: () => app.text.flush(),
      deleteWord: () => app.text.deleteSelected(),
      showPastedWords: (_obj, at, count) => app.text.pasted(at, count),
      isTypingField: (t) => app.keyboard.owns(t),
      toast: (m) => app.toast(m),
      refresh: () => app.refreshButtons(),
      get ceilingText() {
        return ceilingText();
      },
    };
  }

  /** Records an applied edit as one undo step (of the block `scope` or of the page) and saves it. */
  private record(cmd: Command | null, scope?: Block, redraw = true): void {
    if (!cmd) return;
    (scope ? this.histories.of(scope) : this.histories.page).push(cmd);
    this.edited(cmd);
    if (redraw) this.mainDirty = true;
  }

  private edited(cmd: Command): void {
    for (const id of cmd.targets ?? [cmd.target]) {
      this.session?.objectChanged(id);
      if (this.page?.find(id)?.deleted) this.previews.forget(id);
    }
    this.select.validate();
    this.refreshButtons();
  }

  /** Undo/redo: of the focused block in focus (a word still in the zone is inserted first), of the page outside focus. */
  private undoRedo(redo: boolean): void {
    if (!this.session) return;
    this.cancelPen();
    this.lasso.clear();
    this.text.flush();
    const h = this.focus ? this.histories.of(this.focus) : this.histories.page;
    const cmd = this.text.afterHistory(redo ? h.redo() : h.undo(), redo); // selection off, cursor to the place of the edit
    if (!cmd) return;
    const o = this.page?.find(cmd.target);
    if (o && !this.focus) this.showVectorsUntilPreview(o);
    this.edited(cmd);
    this.mainDirty = true;
  }

  /** After a resize: vectors (when outlines are cached) instead of a placeholder until the new preview is built. */
  private showVectorsUntilPreview(o: Block): void {
    if (o.kind === 'canvas' && !o.deleted && o.strokes.length > 0 && o.outlines.size >= o.strokes.length && !this.previews.fresh(o)) this.keepVector = o;
  }

  private drawFinished(b: CanvasObject, stroke: Stroke, cam: Camera): void {
    // Move the finished stroke to the main layer without redrawing the rest.
    const g = this.focusGeometry(b);
    if (this.mainDirty || b !== this.focus || !drawFinishedInWindow(this.mainCtx, this.dpr, g, stroke, cam, b.outlines.get(stroke))) this.mainDirty = true;
  }

  // ---------- rendering ----------

  private frame(): void {
    const start = performance.now();
    this.diag.onFrame(start);
    this.placeFocus();
    this.stepAnim(start);
    if (this.crumbs && !this.anim && this.crumbs.tick(start)) this.renderCrumbs();
    if (this.previews.version !== this.previewVersion) {
      this.previewVersion = this.previews.version;
      this.mainDirty = true;
    }
    if (this.mainDirty) this.renderMain();
    if (this.activeDirty) this.renderActive();
    const page = this.page;
    if (page && this.focus?.kind !== 'canvas') {
      const view = visibleWorld(this.pageCam, this.W, this.H);
      const deadline = Math.max(performance.now() + MIN_SLICE_MS, start + FRAME_WORK_MS);
      this.previews.step(deadline, (id) => {
        const o = page.find(id);
        return o ? rectDistance(o.bounds, view) : Infinity;
      });
    }
    this.diagPanel.tick(start);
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
        mix: this.mix,
        bars: this.bars,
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
    if (this.focus?.kind === 'text') {
      this.text.draw(ctx, this.anim ? this.mix : 1);
    } else if (this.focus) {
      this.lasso.drawOverlay(ctx, this.canvasCam(), workArea(this.W, this.H, this.bars));
    } else {
      this.select.drawOverlay(ctx, this.pageCam);
      this.lasso.drawOverlay(ctx, this.pageCam, { x: 0, y: 0, w: this.W, h: this.H });
      this.minimap.draw(page, this.pageCam, this.W, this.H, this.dpr);
    }
    this.select.layoutBar(this.pageCam, this.W, this.H, !this.focus && !this.anim, this.bars);
    this.lasso.layoutBar(this.focus ? this.canvasCam() : this.pageCam, this.W, this.H, !this.anim, this.bars);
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
    this.toasts++;
    this.toaster.show(msg);
  }

  // ---------- the other language ----------

  private makeSwitchHost(): SwitchHost {
    const app = this;
    return {
      ready: () => app.session !== null && !app.busy,
      settleShow: () => app.showControl.settle(),
      finishWriting: () => app.finishWriting(),
      save: () => app.saveAll(),
      resume: () => {
        if (app.focus?.kind === 'text') app.keyboard.enter();
        app.refreshButtons();
      },
      store: (l) => storeLanguage(l),
      reload: () => location.reload(),
      toast: (m) => app.toast(m),
    };
  }

  /**
   * Everything being written becomes content: the pen gesture ends, the word of the zone and the word being typed
   * are inserted. False when something was refused: its toast is on the screen and must stay readable.
   */
  private finishWriting(): boolean {
    const said = this.toasts;
    this.pult.abort();
    this.cancelPen();
    this.text.flush();
    this.keyboard.exit(); // nothing more can be typed; the on-screen keyboard closes
    return this.toasts === said;
  }

  /** Writes the pages of the sessions; false when something of them is not on the device. */
  private async saveAll(): Promise<boolean> {
    const sessions = [this.userSession, this.session].filter((s) => s !== null);
    if (sessions.some((s) => !s.persistent)) return false; // the page lives in memory only: a restart would lose it
    await Promise.all(sessions.map((s) => s.flush()));
    return sessions.every((s) => !s.hasPending);
  }

  private buildUi(): void {
    $('test-page').addEventListener('click', () => void this.toggleTestPage());
    this.updateUi();
  }

  private toolsChanged(): void {
    const tools = this.toolbars.state;
    this.tapSelect.userChose();
    if (tools.pageTool !== 'select') this.select.clear();
    if ((this.focus ? tools.focusTool : tools.pageTool) !== 'lasso') this.lasso.clear();
    this.updateUi();
  }

  private refreshButtons(): void {
    this.keyboard.sync(); // every change of the typed word (finished by a tap, undo, exit…) passes here
    const h = this.focus ? this.histories.peek(this.focus) : this.histories.page;
    const sheet = this.lassoSheet();
    this.toolbars.update(
      this.focus?.kind ?? 'page',
      this.session !== null,
      h?.canUndo ?? false,
      h?.canRedo ?? false,
      this.text.selectedIndex !== null,
      this.keyboard.softOpen,
      this.clipboard.canPaste,
      sheet !== null && sheet.strokes.length > 0,
    );
  }

  private updateUi(): void {
    const inFocus = this.focus !== null;
    const ready = this.session !== null;
    this.refreshButtons();
    this.minimap.setVisible(!inFocus && ready); // before the column is put: it stands below the minimap
    this.measureBars();
    $('crumbs').classList.toggle('hidden', !inFocus);
    const hint = $('hint');
    hint.classList.toggle('hidden', inFocus || ready);
    hint.textContent = t.app.loading;
    const onTest = ready && this.session !== this.userSession;
    $('test-page').textContent = onTest ? t.page.testBack : t.page.testOpen;
    this.renderCrumbs();
    this.mainDirty = true;
  }

  private renderCrumbs(): void {
    renderCrumbs($('crumbs'), this.crumbs, (c, i) => {
      const now = performance.now();
      if (i === 0) this.exitFocus(now); // М-8: crumb ×1 leaves focus
      else {
        this.finishAnim();
        this.startAnim(now, CRUMB_ANIM_MS, this.pageCam, c.camera, this.mix);
      }
    });
  }

  private readonly diagPanel = new DiagPanel({
    state: () => ({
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
      snapshot: this.frames.last,
      show: this.showControl.diagLines(),
      clipboard: this.clipboard.diagLine(),
    }),
    checkTarget: () => this.focus ?? this.lastFocused,
    session: () => this.session,
    beforeClear: () => (this.cancelPen(), this.lasso.clear(), this.histories.clear(), this.refreshButtons(), (this.mainDirty = true)),
  });
}
