// The picture of a copied block for the system clipboard (step 10.1, Р-10.1): the block drawn alone (no
// panels, handles, selection, nothing around it) into a canvas of its own and encoded to PNG, then put
// into the system clipboard so that it can be pasted into other apps. The app never reads the system
// clipboard (on iPad each read asks the author to confirm).
//
// Size: the block at 2× (sharp on a retina screen) but never more than PNG_MAX_SIDE px on the longer
// side (a 4 M pixel canvas is safe in Safari); a block larger than that is scaled down.
//
// The items of a lasso selection (step 10.2) are drawn the same way, alone, on an opaque WHITE background
// (a transparent one would come out black in some apps) with a small margin; the size is 2× what the
// selection has on the screen now, at most 2048 px on the longer side. Each kind of item draws itself
// (model/canvasItems.ts). The words of a text block (step 10.3) are drawn the same way, in one row on one
// line of the block (the line height, the baseline where the block has it); a typed word goes into the system
// clipboard as TEXT too (`text/plain` in the same ClipboardItem), a handwritten one only as the picture.
//
// The write must start inside the tap that asked for the copy (Safari refuses a clipboard write that
// comes later). The PNG takes time to encode, so the write is given the PROMISE of the picture:
// `copyToSystem` calls the write synchronously and the picture is finished while the browser waits.
// A failure (no API, refused, the picture could not be made) never reaches the author: the application
// clipboard works without it; the reason goes to the diagnostics line.

import { canvasItemKind, groupsRect, type ItemGroup } from '../model/canvasItems';
import { CANVAS_BG } from '../model/canvasObject';
import type { PageObject } from '../model/pageObject';
import { BASELINE, LINE_HEIGHT, SPACE_WIDTH, TEXT_FONT_SIZE, typedFont, type FlowItem } from '../model/textFlow';
import { TYPED_COLOR } from '../model/textObject';
import { OutlineCache, drawStroke } from './render';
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

/** White border around the picture of selected items, px. */
export const ITEMS_PNG_MARGIN = 8;

/**
 * Pixel size of the picture of items whose frame is w × h local units, and the scale it is drawn at
 * (px per local unit): 2× what they have on the screen at `screenScale`, never more than BLOCK_PNG_MAX_SIDE
 * on the longer side (the margin included).
 */
export function itemsPngSize(w: number, h: number, screenScale: number): { width: number; height: number; scale: number } {
  const side = Math.max(w, h, 1e-9);
  const scale = Math.min(BLOCK_PNG_SCALE * screenScale, (BLOCK_PNG_MAX_SIDE - 2 * ITEMS_PNG_MARGIN) / side);
  return { width: Math.max(1, Math.round(w * scale) + 2 * ITEMS_PNG_MARGIN), height: Math.max(1, Math.round(h * scale) + 2 * ITEMS_PNG_MARGIN), scale };
}

/** The items alone (no canvas around them) as a PNG on white. The items are drawn at once (before the first await). */
export async function itemsPng(groups: readonly ItemGroup[], screenScale: number, env: SnapshotEnv = domEnv): Promise<{ blob: Blob; width: number; height: number }> {
  const r = groupsRect(groups);
  if (!r) throw new Error('нечего рисовать: у выделенного нет границ');
  const { width, height, scale } = itemsPngSize(r.w, r.h, screenScale);
  const canvas = env.createCanvas(width, height);
  let painted: Promise<Blob | null>;
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('не удалось создать холст для картинки выделенного');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, width, height);
    const cam = { x: ITEMS_PNG_MARGIN - r.x * scale, y: ITEMS_PNG_MARGIN - r.y * scale, scale };
    for (const g of groups) canvasItemKind(g.kind)?.draw(ctx, g.items, cam, { x: 0, y: 0, w: width, h: height });
    painted = new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch (e) {
    canvas.width = 0;
    canvas.height = 0;
    throw e;
  }
  try {
    const blob = await painted;
    if (!blob) throw new Error('браузер не смог закодировать выделенное в PNG');
    return { blob, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** The typed words of `items` as plain text, separated by a space; null when there is none (a handwritten word is only a picture). */
export function wordsPlainText(items: readonly FlowItem[]): string | null {
  const typed = items.flatMap((it) => (it.type === 'text' ? [it.text] : []));
  return typed.length === 0 ? null : typed.join(' ');
}

/**
 * The words alone (no block, no ruled lines, no cursor) as a PNG on white, in one row separated by the space of the flow, on one
 * line: LINE_HEIGHT high with the baseline where a block has it. `widthOf` is the width of a word as the block lays it out
 * (a typed word is measured by the page). Size and margin as for strokes (itemsPngSize at the scale of the page).
 * The words are drawn at once (before the first await).
 */
export async function wordsPng(items: readonly FlowItem[], widthOf: (it: FlowItem) => number, env: SnapshotEnv = domEnv): Promise<{ blob: Blob; width: number; height: number }> {
  if (items.length === 0) throw new Error('нечего рисовать: нет слов');
  const widths = items.map(widthOf);
  const total = widths.reduce((a, b) => a + b, 0) + SPACE_WIDTH * (items.length - 1);
  const { width, height, scale } = itemsPngSize(total, LINE_HEIGHT, 1);
  const canvas = env.createCanvas(width, height);
  let painted: Promise<Blob | null>;
  try {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('не удалось создать холст для картинки слова');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(0, 0, width, height);
    const outlines = new OutlineCache();
    const sy = ITEMS_PNG_MARGIN + BASELINE * scale;
    let x = 0;
    items.forEach((it, i) => {
      const sx = ITEMS_PNG_MARGIN + x * scale;
      x += widths[i]! + SPACE_WIDTH;
      if (it.type === 'text') {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.scale(scale, scale);
        ctx.fillStyle = TYPED_COLOR;
        ctx.font = typedFont(TEXT_FONT_SIZE);
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.fillText(it.text, 0, 0);
        ctx.restore();
      } else {
        for (const st of it.strokes) drawStroke(ctx, st, { x: sx, y: sy, scale }, outlines.get(st));
      }
    });
    painted = new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch (e) {
    canvas.width = 0;
    canvas.height = 0;
    throw e;
  }
  try {
    const blob = await painted;
    if (!blob) throw new Error('браузер не смог закодировать слово в PNG');
    return { blob, width, height };
  } finally {
    canvas.width = 0;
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
 * Puts the picture into the system clipboard; with `text` (a typed word, step 10.3) the same ClipboardItem also
 * carries it as `text/plain`. Call it synchronously from the handler of the tap or the key: the write is issued
 * before any await. Never rejects; the result says what happened.
 */
export function copyToSystem(picture: () => Promise<{ blob: Blob; width: number; height: number }>, env: SystemClipboardEnv | null, text: string | null = null): Promise<SystemCopy> {
  if (!env?.write) return Promise.resolve({ ok: false, reason: 'в этом браузере нет записи в системный буфер' });
  let size = { width: 0, height: 0, bytes: 0 };
  try {
    const png = picture().then((p) => {
      size = { width: p.width, height: p.height, bytes: p.blob.size };
      return p.blob;
    });
    png.catch(() => {}); // the write below reports it
    return env
      .write([env.item(text === null ? { 'image/png': png } : { 'image/png': png, 'text/plain': Promise.resolve(new Blob([text], { type: 'text/plain' })) })])
      .then((): SystemCopy => ({ ok: true, ...size }))
      .catch((e: unknown): SystemCopy => ({ ok: false, reason: e instanceof Error ? e.message || e.name : String(e) }));
  } catch (e) {
    return Promise.resolve({ ok: false, reason: e instanceof Error ? e.message || e.name : String(e) });
  }
}
