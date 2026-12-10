// Screenshot of the screen content for the push presentation (step 9.1, Р-9.1, М-30, К-19):
// what is on the screen now — page, blocks, annotations; in canvas focus its content at
// the current depth; in text focus the block with the dimmed page — as a PNG at the screen's
// resolution (CSS px × devicePixelRatio), without panels, minimap, cursor, input zone,
// selection, handles, lasso, the stroke being drawn, and without the frame around the focus window.
//
// The frame is built anew from the model by the same drawing as the screen (renderPage in its
// `snapshot` mode) onto a canvas of its own, never copied from the screen canvas: whatever the
// app draws over the page for the author (text cursor, input zone, selection…) never gets here
// because this module has no access to it. Delivery: the system "Поделиться" with the file where
// the browser has it, otherwise a download. Reading the scene changes nothing in the app.

import type { Block, Page } from '../model/page';
import type { Camera, Rect } from '../view/camera';
import { workArea, type Insets } from '../view/layout';
import { download } from './fileDownload';
import { renderPage } from './pageView';
import type { PreviewManager } from './previews';

export type SnapshotMode = 'page' | 'canvas' | 'text';

/** Everything that is needed to redraw the screen's content (the app builds it from its state, read-only). */
export interface SnapshotScene {
  /** Where the camera is: on the page, in canvas focus, in text focus (the focus being entered counts as in focus; being left, as on the page). */
  mode: SnapshotMode;
  page: Page;
  /** Page camera of the screen (in canvas focus it frames the focused block, `inner` is the depth). */
  pageCam: Camera;
  /** Deep-zoom camera of the focused canvas (identity outside canvas focus). */
  inner: Camera;
  /** Focused block (also while the exit animation runs). */
  vectorObj: Block | null;
  /** Opacity of the focus layer: 0 on the page, 1 in focus, between during the animations. */
  mix: number;
  /** Screen size, CSS px. */
  W: number;
  H: number;
  dpr: number;
  /** Top bar and bottom toolbar (with the on-screen keyboard), px. */
  bars: Insets;
  /** Height of the handwriting input zone on screen now (0: none, or hidden by the on-screen keyboard). */
  zoneH: number;
  /** Looked at only: a block with a current preview is drawn from it, as on the screen. */
  previews: PreviewManager;
}

/**
 * The part of the screen that is content, CSS px: the whole screen on the page (the panels float
 * over the page; what is under them is content too); in canvas focus the work area between the bars
 * (the focus layer covers just it); in text focus from the top of the screen to the input zone (what
 * is under the zone and the toolbar is not shown on the screen either).
 */
export function snapshotArea(s: Pick<SnapshotScene, 'mode' | 'W' | 'H' | 'bars' | 'zoneH'>): Rect {
  if (s.mode === 'canvas') return workArea(s.W, s.H, s.bars);
  if (s.mode === 'text') return { x: 0, y: 0, w: s.W, h: Math.max(0, s.H - s.bars.bottom - s.zoneH) };
  return { x: 0, y: 0, w: s.W, h: s.H };
}

/** The area in device pixels, on the pixel grid of the screen: content drawn into it lands on the same pixels as on the screen. */
export function frameBox(area: Rect, dpr: number): Rect {
  const x = Math.round(area.x * dpr);
  const y = Math.round(area.y * dpr);
  return { x, y, w: Math.round((area.x + area.w) * dpr) - x, h: Math.round((area.y + area.h) * dpr) - y };
}

/** Draws the content of the screen into `ctx` so that the frame box starts at the canvas origin; returns the box. */
export function paintSnapshot(ctx: CanvasRenderingContext2D, s: SnapshotScene): Rect {
  const box = frameBox(snapshotArea(s), s.dpr);
  ctx.setTransform(s.dpr, 0, 0, s.dpr, -box.x, -box.y);
  renderPage(
    ctx,
    {
      page: s.page,
      pageCam: s.pageCam,
      W: s.W,
      H: s.H,
      dpr: s.dpr,
      vectorObj: s.vectorObj,
      inner: s.inner,
      mix: s.mix,
      bars: s.bars,
      previews: s.previews,
      snapshot: true,
    },
    null,
  );
  return box;
}

/** What the app needs from the canvas of a frame (an HTMLCanvasElement fits; tests give a fake). */
export interface SnapshotCanvas {
  width: number;
  height: number;
  getContext(type: '2d', options?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
}

export interface SnapshotEnv {
  createCanvas(width: number, height: number): SnapshotCanvas;
  now(): number;
}

export const domEnv: SnapshotEnv = {
  createCanvas(width, height) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  },
  now: () => performance.now(),
};

export interface Snapshot {
  blob: Blob;
  /** Size in device pixels. */
  width: number;
  height: number;
  /** Time of drawing the frame and of encoding it to PNG, ms. */
  drawMs: number;
  encodeMs: number;
}

/** The content of the screen as a PNG. Rejects when there is nothing to show (empty area) or the browser cannot make the picture. */
export async function takeSnapshot(scene: SnapshotScene, env: SnapshotEnv = domEnv): Promise<Snapshot> {
  const t0 = env.now();
  const box = frameBox(snapshotArea(scene), scene.dpr);
  if (box.w < 1 || box.h < 1) throw new Error('нечего показывать: область содержимого пуста');
  const canvas = env.createCanvas(box.w, box.h);
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('не удалось создать холст для кадра');
    paintSnapshot(ctx, scene);
    const t1 = env.now();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('браузер не смог закодировать кадр в PNG');
    return { blob, width: box.w, height: box.h, drawMs: t1 - t0, encodeMs: env.now() - t1 };
  } finally {
    canvas.width = 0; // Safari keeps canvas memory until the canvas is shrunk
    canvas.height = 0;
  }
}

/** `portulano-2026-11-27-143005.png` (local date and time). */
export function snapshotFileName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return `portulano-${date}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.png`;
}

export type Delivery =
  /** The system "Поделиться" took the file. */
  | { kind: 'shared' }
  /** Saved through a download link (`reason`: why not shared — no Web Share API for files, or it failed). */
  | { kind: 'downloaded'; reason?: string }
  /** The author closed the system window: not an error. */
  | { kind: 'cancelled' };

/** What delivery needs from the browser (navigator.share / canShare and the download link). */
export interface DeliveryEnv {
  canShare?: (data: ShareData) => boolean;
  share?: (data: ShareData) => Promise<void>;
  download(file: File): void;
}

/** The system "Поделиться" with the file where the browser allows it; otherwise (or when sharing fails) a download. */
export async function deliverSnapshot(file: File, env: DeliveryEnv): Promise<Delivery> {
  const data: ShareData = { files: [file] };
  if (!env.share || !env.canShare?.(data)) {
    env.download(file);
    return { kind: 'downloaded' };
  }
  try {
    await env.share(data);
    return { kind: 'shared' };
  } catch (e) {
    if ((e as { name?: string } | null)?.name === 'AbortError') return { kind: 'cancelled' };
    // Typically NotAllowedError: the tap is "too old" after a long drawing. The frame is not lost.
    env.download(file);
    return { kind: 'downloaded', reason: e instanceof Error ? e.message || e.name : String(e) };
  }
}

/** The system "Поделиться" and the download link of this browser. */
export function browserDelivery(): DeliveryEnv {
  return { canShare: navigator.canShare?.bind(navigator), share: navigator.share?.bind(navigator), download };
}

/** The last frame, for the diagnostics panel. */
export interface LastSnapshot {
  at: Date;
  name: string;
  width: number;
  height: number;
  bytes: number;
  drawMs: number;
  encodeMs: number;
  delivery: Delivery['kind'] | 'failed' | 'relay';
  note?: string;
}

/** Diagnostics line: size, PNG size and the time of the last frame. */
export function snapshotLine(s: LastSnapshot | null): string {
  if (!s) return 'Последний кадр: нет';
  const kb = (s.bytes / 1024).toFixed(1);
  const how = { shared: 'отдан в «Поделиться»', downloaded: 'скачан', cancelled: 'отменён', failed: 'не удался', relay: 'для реле (см. строку показа)' }[s.delivery];
  const time = `рисование ${Math.round(s.drawMs)} мс + PNG ${Math.round(s.encodeMs)} мс`;
  return `Последний кадр: ${s.width}×${s.height} px, ${kb} КБ, ${time}; ${how}${s.note ? ` (${s.note})` : ''}`;
}

/**
 * The button "Показать" of the column is there during a show only (one tap sends the frame); without a show the
 * item "Показать" of "Меню" does the job. false: the button never shows, the menu item is the only way.
 */
export const SHOW_BUTTON_DURING_SHOW = true;

/** The button "Показать": takes the frame of the scene and hands it out. The app only supplies the scene and a place for messages. */
export class ShowButton {
  private busy = false;
  private ready = false;
  private live = false;
  last: LastSnapshot | null = null;

  /**
   * `onTap`: what a tap does (step 9.3: the menu of the show, or a frame to the relay). Without it a tap
   * takes the frame and hands it to the system "Поделиться" / the download (step 9.1, `show()`).
   */
  constructor(
    private readonly button: HTMLButtonElement,
    private readonly scene: () => SnapshotScene | null,
    private readonly report: (message: string) => void,
    private readonly done: () => void,
    private readonly env: SnapshotEnv = domEnv,
    private readonly delivery: () => DeliveryEnv = browserDelivery,
    onTap?: () => void,
  ) {
    button.addEventListener('click', () => (onTap ? onTap() : void this.show()));
  }

  /** A page is shown. */
  setVisible(v: boolean): void {
    this.ready = v;
    this.showOrHide();
  }

  /** A show is going on. */
  setLive(v: boolean): void {
    this.live = v;
    this.showOrHide();
  }

  private showOrHide(): void {
    this.button.classList.toggle('hidden', !(this.ready && this.live && SHOW_BUTTON_DURING_SHOW));
  }

  /** One job at a time; a failure is reported and remembered for the diagnostics. */
  private async run<T>(job: (scene: SnapshotScene) => Promise<T>): Promise<T | null> {
    const scene = this.scene();
    if (this.busy || !scene) return null;
    this.busy = true;
    this.button.disabled = true;
    try {
      return await job(scene);
    } catch (e) {
      this.report(`Кадр не получился: ${e instanceof Error ? e.message : String(e)}`);
      this.last = { at: new Date(), name: '', width: 0, height: 0, bytes: 0, drawMs: 0, encodeMs: 0, delivery: 'failed', note: String(e) };
      return null;
    } finally {
      this.busy = false;
      this.button.disabled = false;
      this.done();
    }
  }

  /** The frame of the screen as a PNG for the relay; null when there is nothing to show or it could not be made (reported). */
  capture(): Promise<Blob | null> {
    return this.run(async (scene) => {
      const snap = await takeSnapshot(scene, this.env);
      this.last = { at: new Date(), name: '', width: snap.width, height: snap.height, bytes: snap.blob.size, drawMs: snap.drawMs, encodeMs: snap.encodeMs, delivery: 'relay' };
      return snap.blob;
    });
  }

  /** Takes the frame and hands it to the system "Поделиться" or downloads it (step 9.1). */
  async show(): Promise<void> {
    await this.run(async (scene) => {
      const snap = await takeSnapshot(scene, this.env);
      const at = new Date();
      const file = new File([snap.blob], snapshotFileName(at), { type: 'image/png' });
      const d = await deliverSnapshot(file, this.delivery());
      this.last = { at, name: file.name, width: snap.width, height: snap.height, bytes: file.size, drawMs: snap.drawMs, encodeMs: snap.encodeMs, delivery: d.kind };
      if (d.kind === 'downloaded' && d.reason) this.last.note = `«Поделиться» не сработало: ${d.reason}`;
      this.report(d.kind === 'cancelled' ? 'Отправка кадра отменена' : d.kind === 'shared' ? 'Кадр отдан' : `Кадр скачан: ${file.name}`);
    });
  }
}
