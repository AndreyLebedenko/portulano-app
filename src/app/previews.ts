// Raster previews of canvas blocks outside focus (Р-7.3, М-10, К-5).
// Decisions (resolution, budget, order) are in previewPlan.ts; this is the DOM side:
// bitmaps, the build queue and time-sliced building. A preview is never built in one
// go: each frame gets a time slice, a block without a preview shows a placeholder.

import type { Stroke } from '../ink/stroke';
import type { CanvasObject } from '../model/canvasObject';
import { CANVAS_BG } from '../model/canvasObject';
import {
  PREVIEW_BUDGET_BYTES,
  MIN_DENSITY,
  nextBuild,
  planEviction,
  previewSize,
  type BuildRequest,
  type PreviewSize,
} from './previewPlan';
import { drawStroke } from './render';

interface Entry {
  canvas: HTMLCanvasElement;
  size: PreviewSize;
  /** Density that was asked for; `size.density` is lower when the budget forced it. */
  requested: number;
  /** contentHash of the strokes the bitmap was drawn from. */
  hash: string;
  /** Object revision the hash was last confirmed for (cheap fast path). */
  revision: number;
  /** Block size (page units) the bitmap was drawn for; a resized block needs a new one. */
  bw: number;
  bh: number;
}

interface Job {
  obj: CanvasObject;
  strokes: readonly Stroke[];
  revision: number;
  hash: string;
  requested: number;
  size: PreviewSize;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  next: number;
  bw: number;
  bh: number;
}

const sameSize = (e: { bw: number; bh: number }, obj: CanvasObject) => e.bw === obj.bounds.w && e.bh === obj.bounds.h;

interface Want {
  obj: CanvasObject;
  density: number;
  distance: number;
}

/** Safari keeps canvas memory until the canvas is shrunk; release it explicitly. */
function freeCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

export interface PreviewStats {
  count: number;
  bytes: number;
  queued: number;
  building: string | null;
}

export class PreviewManager {
  private readonly entries = new Map<string, Entry>();
  private job: Job | null = null;
  private readonly wants = new Map<string, Want>();
  private readonly warms = new Map<string, Want>();
  private queued = 0;
  private _version = 0;

  constructor(
    private readonly budget = PREVIEW_BUDGET_BYTES,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * Call before each page render: requests are collected anew by every render and
   * stay in force (frames without a render keep building) until the next one.
   */
  beginCollect(): void {
    this.wants.clear();
    this.warms.clear();
  }

  /** Changes whenever a finished preview is added (the page must be redrawn). */
  get version(): number {
    return this._version;
  }

  /**
   * Bitmap to draw for the object (possibly stale or of another density), if any.
   * Not after a resize: a bitmap of another size would be drawn stretched.
   */
  bitmap(obj: CanvasObject): HTMLCanvasElement | undefined {
    const e = this.entries.get(obj.id);
    return e && sameSize(e, obj) ? e.canvas : undefined;
  }

  /** Is the cached preview drawn from the object's current content (by contentHash) and size? */
  fresh(obj: CanvasObject): boolean {
    const e = this.entries.get(obj.id);
    if (!e || !sameSize(e, obj)) return false;
    if (e.revision === obj.revision) return true;
    if (e.hash !== obj.contentHash) return false;
    e.revision = obj.revision;
    return true;
  }

  /** The object should have a preview of `density`; `distance` from the viewport orders the work. */
  request(obj: CanvasObject, density: number, distance: number): void {
    this.wants.set(obj.id, { obj, density, distance });
  }

  /** The object should get its outline cache filled (for vector drawing), in slices. */
  requestWarm(obj: CanvasObject, distance: number): void {
    this.warms.set(obj.id, { obj, density: 0, distance });
  }

  isWarmWanted(obj: { id: string }): boolean {
    return this.warms.has(obj.id);
  }

  stats(): PreviewStats {
    let bytes = this.job ? this.job.size.bytes : 0;
    for (const e of this.entries.values()) bytes += e.size.bytes;
    return { count: this.entries.size, bytes, queued: this.queued, building: this.job?.obj.id ?? null };
  }

  /** Drops the preview of one object (deleted block). */
  forget(id: string): void {
    this.evict(id);
    if (this.job?.obj.id === id) {
      freeCanvas(this.job.canvas);
      this.job = null;
    }
  }

  /** Drops everything (page switch). */
  clear(): void {
    for (const e of this.entries.values()) freeCanvas(e.canvas);
    this.entries.clear();
    if (this.job) freeCanvas(this.job.canvas);
    this.job = null;
    this.wants.clear();
    this.warms.clear();
    this.queued = 0;
  }

  private evict(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    freeCanvas(e.canvas);
    this.entries.delete(id);
  }

  private needsBuild(w: Want): boolean {
    const e = this.entries.get(w.obj.id);
    return !e || e.requested !== w.density || !this.fresh(w.obj);
  }

  /**
   * Does preview work until `deadline` (performance.now() clock). `distance` gives
   * the current distance of a cached object's block from the viewport.
   */
  step(deadline: number, distance: (id: string) => number): void {
    const requests: BuildRequest[] = [];
    for (const w of this.wants.values()) {
      if (w.obj.strokes.length === 0) continue;
      if (this.needsBuild(w)) requests.push({ id: w.obj.id, density: w.density, distance: w.distance, hasSomething: this.entries.has(w.obj.id) });
    }
    const warms = [...this.warms.values()].filter((w) => w.obj.outlines.size < w.obj.strokes.length);
    this.queued = requests.length + warms.length;

    // A job whose block is no longer wanted at that density, or was edited, is dropped.
    const j = this.job;
    if (j) {
      const w = this.wants.get(j.obj.id);
      if (!w || w.density !== j.requested || j.obj.revision !== j.revision || !sameSize(j, j.obj)) {
        freeCanvas(j.canvas);
        this.job = null;
      }
    }

    const buildingId = this.job?.obj.id;
    const pending = requests.filter((r) => r.id !== buildingId);
    while (this.now() < deadline) {
      if (this.job) {
        this.slice(this.job, deadline);
        continue;
      }
      const next = nextBuild(pending);
      // Blocks with nothing to show first, then outline warming, then upgrades.
      if (next && !next.hasSomething) {
        pending.splice(pending.indexOf(next), 1);
        this.start(this.wants.get(next.id)!, distance);
        continue;
      }
      const warm = warms.sort((x, y) => x.distance - y.distance)[0];
      if (warm) {
        if (warm.obj.outlines.warm(warm.obj.strokes, deadline, this.now)) warms.shift();
        continue;
      }
      if (!next) return;
      pending.splice(pending.indexOf(next), 1);
      this.start(this.wants.get(next.id)!, distance);
    }
  }

  /** Starts a build, freeing far previews / lowering density to stay within budget. */
  private start(w: Want, distance: (id: string) => number): boolean {
    const obj = w.obj;
    const infos = [...this.entries.entries()].map(([id, e]) => ({ id, bytes: e.size.bytes, distance: distance(id) }));
    // Visible previews and the block's own current one stay while the new one is built.
    const keep = new Set(infos.filter((i) => i.distance === 0).map((i) => i.id));
    keep.add(obj.id);
    for (let d = w.density; d >= MIN_DENSITY; d /= 2) {
      const size = previewSize(obj.bounds, d);
      const plan = planEviction(infos, size.bytes, this.budget, keep);
      if (!plan.fits) continue;
      for (const id of plan.evict) this.evict(id);
      const canvas = document.createElement('canvas');
      canvas.width = size.w;
      canvas.height = size.h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = CANVAS_BG;
      ctx.fillRect(0, 0, size.w, size.h);
      this.job = {
        obj,
        strokes: obj.strokes,
        revision: obj.revision,
        hash: obj.contentHash,
        requested: w.density,
        size,
        canvas,
        ctx,
        next: 0,
        bw: obj.bounds.w,
        bh: obj.bounds.h,
      };
      return true;
    }
    return false; // does not fit even at the lowest density: keep the placeholder
  }

  private slice(j: Job, deadline: number): void {
    // The bitmap side is rounded up (< 1 px of slack); content is drawn at the density.
    const cam = { x: 0, y: 0, scale: j.size.density };
    const outlines = j.obj.outlines;
    while (j.next < j.strokes.length) {
      const s = j.strokes[j.next++]!;
      drawStroke(j.ctx, s, cam, outlines.has(s) ? outlines.get(s) : undefined);
      if ((j.next & 3) === 0 && this.now() >= deadline) return;
    }
    const old = this.entries.get(j.obj.id);
    if (old) freeCanvas(old.canvas);
    this.entries.set(j.obj.id, { canvas: j.canvas, size: j.size, requested: j.requested, hash: j.hash, revision: j.revision, bw: j.bw, bh: j.bh });
    this.job = null;
    this._version++;
  }
}
