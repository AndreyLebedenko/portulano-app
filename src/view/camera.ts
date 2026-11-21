// Camera = similarity transform world → screen: screen = world · scale + (x, y).
// Used for the page camera (page → screen) and for the camera inside a focused
// canvas (local → block space). Pure functions, no DOM.

export interface Vec {
  x: number;
  y: number;
}

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ScaleLimits {
  min: number;
  max: number;
}

export const IDENTITY: Camera = { x: 0, y: 0, scale: 1 };

/** Page camera limits (outside focus). */
export const PAGE_SCALE: ScaleLimits = { min: 0.1, max: 8 };
/** Deep zoom limits inside a focused canvas (Р-6.7). Not tied to block size. */
export const CANVAS_SCALE: ScaleLimits = { min: 0.25, max: 10_000 };

export function toScreen(cam: Camera, p: Vec): Vec {
  return { x: p.x * cam.scale + cam.x, y: p.y * cam.scale + cam.y };
}

export function toWorld(cam: Camera, s: Vec): Vec {
  return { x: (s.x - cam.x) / cam.scale, y: (s.y - cam.y) / cam.scale };
}

export function pan(cam: Camera, dx: number, dy: number): Camera {
  return { x: cam.x + dx, y: cam.y + dy, scale: cam.scale };
}

export function clampScale(s: number, lim: ScaleLimits): number {
  return s < lim.min ? lim.min : s > lim.max ? lim.max : s;
}

/**
 * Two-finger pinch step from finger positions (prevA, prevB) to (curA, curB), all in
 * the camera's SCREEN space. Scale changes by |curA−curB| / |prevA−prevB| (clamped);
 * the world point that was under the midpoint of the fingers ends up under the new
 * midpoint, so the content follows the fingers (pan and zoom in one move).
 */
export function pinch(cam: Camera, prevA: Vec, prevB: Vec, curA: Vec, curB: Vec, lim: ScaleLimits): Camera {
  const d0 = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y);
  const d1 = Math.hypot(curB.x - curA.x, curB.y - curA.y);
  const m0 = { x: (prevA.x + prevB.x) / 2, y: (prevA.y + prevB.y) / 2 };
  const m1 = { x: (curA.x + curB.x) / 2, y: (curA.y + curB.y) / 2 };
  const ratio = d0 > 0 && d1 > 0 ? d1 / d0 : 1;
  return zoomAround(cam, m0, m1, cam.scale * ratio, lim);
}

/** Set scale to `scale` (clamped) keeping the world point under screen `from` under screen `to`. */
export function zoomAround(cam: Camera, from: Vec, to: Vec, scale: number, lim: ScaleLimits): Camera {
  const anchor = toWorld(cam, from);
  const s = clampScale(scale, lim);
  return { x: to.x - anchor.x * s, y: to.y - anchor.y * s, scale: s };
}

/**
 * Composite local → screen camera of a focused canvas:
 * local --inner--> block space (page units from block origin) --offset--> page --page--> screen.
 */
export function composeCanvas(page: Camera, block: Vec, inner: Camera): Camera {
  return {
    x: page.x + page.scale * (block.x + inner.x),
    y: page.y + page.scale * (block.y + inner.y),
    scale: page.scale * inner.scale,
  };
}

/** Screen point → block space of a block at `block` origin under the page camera. */
export function screenToBlock(page: Camera, block: Vec, s: Vec): Vec {
  const p = toWorld(page, s);
  return { x: p.x - block.x, y: p.y - block.y };
}

/** Page camera that shows `rect` (page units) centred, filling `fill` of the viewport. */
export function fitRect(rect: Rect, viewW: number, viewH: number, fill: number, lim: ScaleLimits): Camera {
  const scale = clampScale(Math.min((viewW * fill) / rect.w, (viewH * fill) / rect.h), lim);
  return {
    x: viewW / 2 - (rect.x + rect.w / 2) * scale,
    y: viewH / 2 - (rect.y + rect.h / 2) * scale,
    scale,
  };
}

/**
 * Interpolation for smooth camera moves: scale geometrically, and the world point
 * at the viewport centre linearly, so the motion looks uniform at any zoom ratio.
 */
export function lerpCamera(a: Camera, b: Camera, t: number, viewW: number, viewH: number): Camera {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const c = { x: viewW / 2, y: viewH / 2 };
  const ca = toWorld(a, c);
  const cb = toWorld(b, c);
  const scale = a.scale * Math.pow(b.scale / a.scale, t);
  const wx = ca.x + (cb.x - ca.x) * t;
  const wy = ca.y + (cb.y - ca.y) * t;
  return { x: c.x - wx * scale, y: c.y - wy * scale, scale };
}

export function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** World rectangle visible through `cam` in a viewport of viewW × viewH screen pixels. */
export function visibleWorld(cam: Camera, viewW: number, viewH: number): Rect {
  const a = toWorld(cam, { x: 0, y: 0 });
  return { x: a.x, y: a.y, w: viewW / cam.scale, h: viewH / cam.scale };
}

export function rectContains(r: Rect, p: Vec): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}
