// Minimap element (Р-6.8, М-2): top right; page bounds, objects as rectangles and
// the viewport. Tap → the viewport is centred there; dragging → the viewport follows.
// The minimap is UI outside the work area (like the buttons), so it handles its own
// pointer events; transforms are the pure functions of view/minimap.ts.

import type { Page } from '../model/page';
import { visibleWorld, type Camera, type Vec } from '../view/camera';
import { minimapCamera, minimapSize, minimapToPage } from '../view/minimap';
import { rectToScreen } from './render';

export class MinimapView {
  private cam: Camera = { x: 0, y: 0, scale: 1 };
  private dragId: number | null = null;
  private w = 0;
  private h = 0;

  constructor(
    private readonly el: HTMLCanvasElement,
    private readonly navigate: (pagePoint: Vec) => void,
  ) {
    const go = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      this.navigate(minimapToPage(this.cam, { x: e.clientX - r.left, y: e.clientY - r.top }));
    };
    el.addEventListener('pointerdown', (e) => {
      if (this.dragId !== null) return;
      e.preventDefault();
      this.dragId = e.pointerId;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* no active pointer */
      }
      go(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.dragId) go(e);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.dragId) this.dragId = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    for (const t of ['touchstart', 'touchmove', 'contextmenu']) el.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  }

  setVisible(v: boolean): void {
    this.el.classList.toggle('hidden', !v);
    if (!v) this.dragId = null;
  }

  draw(page: Page, pageCam: Camera, viewW: number, viewH: number, dpr: number): void {
    const bounds = page.bounds;
    const size = minimapSize(bounds);
    if (size.w !== this.w || size.h !== this.h) {
      this.w = size.w;
      this.h = size.h;
      this.el.width = Math.round(size.w * dpr);
      this.el.height = Math.round(size.h * dpr);
      this.el.style.width = `${size.w}px`;
      this.el.style.height = `${size.h}px`;
    }
    this.cam = minimapCamera(bounds, size.w, size.h);
    const ctx = this.el.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const pb = rectToScreen(this.cam, bounds);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(pb.x, pb.y, pb.w, pb.h);
    ctx.strokeStyle = '#a9b3c4';
    ctx.lineWidth = 1;
    ctx.strokeRect(pb.x + 0.5, pb.y + 0.5, pb.w - 1, pb.h - 1);
    ctx.fillStyle = '#c9d1de';
    ctx.strokeStyle = '#8a93a3';
    for (const o of page.live) {
      const r = rectToScreen(this.cam, o.bounds);
      ctx.fillRect(r.x, r.y, Math.max(1, r.w), Math.max(1, r.h));
    }
    const a = page.annotations.bounds;
    if (a) {
      const r = rectToScreen(this.cam, a);
      ctx.strokeStyle = 'rgba(214, 45, 45, 0.6)';
      ctx.strokeRect(r.x + 0.5, r.y + 0.5, Math.max(1, r.w), Math.max(1, r.h));
    }
    const v = rectToScreen(this.cam, visibleWorld(pageCam, viewW, viewH));
    ctx.fillStyle = 'rgba(47, 125, 246, 0.12)';
    ctx.fillRect(v.x, v.y, v.w, v.h);
    ctx.strokeStyle = '#2f7df6';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(v.x, v.y, v.w, v.h);
  }
}
