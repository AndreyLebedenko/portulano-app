// The picture of a copied block for the system clipboard (step 10.1, Р-10.1): the block drawn alone (no
// panels, handles, selection, nothing around it) into a canvas of its own and encoded to PNG, then put
// into the system clipboard so that it can be pasted into other apps. The app never reads the system
// clipboard (on iPad each read asks the author to confirm).
//
// Size: the block at 2× (sharp on a retina screen) but never more than PNG_MAX_SIDE px on the longer
// side (a 4 M pixel canvas is safe in Safari); a block larger than that is scaled down.
//
// The write must start inside the tap that asked for the copy (Safari refuses a clipboard write that
// comes later). The PNG takes time to encode, so the write is given the PROMISE of the picture:
// `copyToSystem` calls the write synchronously and the picture is finished while the browser waits.
// A failure (no API, refused, the picture could not be made) never reaches the author: the application
// clipboard works without it; the reason goes to the diagnostics line.

import type { PageObject } from '../model/pageObject';
import { domEnv, type SnapshotEnv } from './snapshot';

/** Longest side of the block picture, px. */
export const BLOCK_PNG_MAX_SIDE = 2048;
export const BLOCK_PNG_SCALE = 2;

/** Pixel size of the picture of a block of w × h page units, and the scale it is drawn at. */
export function blockPngSize(w: number, h: number): { width: number; height: number; scale: number } {
  const side = Math.max(w, h, 1);
  const scale = Math.min(BLOCK_PNG_SCALE, BLOCK_PNG_MAX_SIDE / side);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), scale };
}

/** The block alone as a PNG. The block is drawn at once (before the first await), so it may be changed or deleted right after the call. */
export async function blockPng(obj: PageObject, env: SnapshotEnv = domEnv): Promise<{ blob: Blob; width: number; height: number }> {
  const b = obj.bounds;
  const { width, height, scale } = blockPngSize(b.w, b.h);
  const canvas = env.createCanvas(width, height);
  let painted: Promise<Blob | null>;
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('не удалось создать холст для картинки блока');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    obj.render(ctx, { cam: { x: -b.x * scale, y: -b.y * scale, scale }, clip: { x: 0, y: 0, w: width, h: height }, mode: 'vector' });
    painted = new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch (e) {
    canvas.width = 0;
    canvas.height = 0;
    throw e;
  }
  try {
    const blob = await painted;
    if (!blob) throw new Error('браузер не смог закодировать блок в PNG');
    return { blob, width, height };
  } finally {
    canvas.width = 0; // Safari keeps canvas memory until the canvas is shrunk
    canvas.height = 0;
  }
}

/** The part of the browser clipboard this module uses (tests give a fake). */
export interface SystemClipboardEnv {
  /** navigator.clipboard.write; absent where the browser has no asynchronous clipboard API. */
  write?(items: unknown[]): Promise<void>;
  /** new ClipboardItem({ 'image/png': picture }). */
  item(types: Record<string, Promise<Blob>>): unknown;
}

/** The clipboard of this browser; null where there is none (no API, or no ClipboardItem). */
export function browserClipboard(): SystemClipboardEnv | null {
  if (typeof navigator === 'undefined' || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return null;
  const c = navigator.clipboard;
  return { write: (items) => c.write(items as ClipboardItem[]), item: (types) => new ClipboardItem(types) };
}

export type SystemCopy = { ok: true; width: number; height: number; bytes: number } | { ok: false; reason: string };

/**
 * Puts the picture into the system clipboard. Call it synchronously from the handler of the tap or the
 * key: the write is issued before any await. Never rejects; the result says what happened.
 */
export function copyToSystem(picture: () => Promise<{ blob: Blob; width: number; height: number }>, env: SystemClipboardEnv | null): Promise<SystemCopy> {
  if (!env?.write) return Promise.resolve({ ok: false, reason: 'в этом браузере нет записи в системный буфер' });
  let size = { width: 0, height: 0, bytes: 0 };
  try {
    const png = picture().then((p) => {
      size = { width: p.width, height: p.height, bytes: p.blob.size };
      return p.blob;
    });
    png.catch(() => {}); // the write below reports it
    return env
      .write([env.item({ 'image/png': png })])
      .then((): SystemCopy => ({ ok: true, ...size }))
      .catch((e: unknown): SystemCopy => ({ ok: false, reason: e instanceof Error ? e.message || e.name : String(e) }));
  } catch (e) {
    return Promise.resolve({ ok: false, reason: e instanceof Error ? e.message || e.name : String(e) });
  }
}
