// Step 9.1: the screenshot of the screen content for the push presentation (Р-9.1, М-30, К-19):
// the size of the frame, the camera (page, canvas focus at depth, text focus), no interface in it,
// no change of the state by the tap, delivery (share with a file / download / cancel).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendWord } from '../src/model/edits';
import { normalizeWord } from '../src/model/inkNormalize';
import { Page } from '../src/model/page';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import type { CanvasObject } from '../src/model/canvasObject';
import type { TextObject } from '../src/model/textObject';
import { Histories } from '../src/model/history';
import { Diagnostics } from '../src/app/diagnostics';
import { diagText } from '../src/app/diagPanel';
import { drawInputZone } from '../src/app/textFocusView';
import { FOCUS_FRAME_COLOR } from '../src/app/focusView';
import { renderPage } from '../src/app/pageView';
import { PreviewManager } from '../src/app/previews';
import {
  ShowButton,
  deliverSnapshot,
  frameBox,
  snapshotArea,
  snapshotFileName,
  snapshotLine,
  takeSnapshot,
  type DeliveryEnv,
  type LastSnapshot,
  type SnapshotCanvas,
  type SnapshotEnv,
  type SnapshotScene,
} from '../src/app/snapshot';
import { TextFocus } from '../src/app/textFocus';
import { CANVAS_SCALE, IDENTITY, PAGE_SCALE, zoomAround } from '../src/view/camera';
import { focusFrame, textFocusFrame, workArea, ZONE_H, zoneRect } from '../src/view/layout';
import { WORD_PAUSE_MS } from '../src/model/wordPause';
import { word } from './helpers/handwriting';

const W = 820;
const H = 1180;
const DPR = 2;
const bars = { top: 64, bottom: 80 };

const stroke = (pts: [number, number][], color = 0x1d1d1fff): Stroke => ({
  tool: 0,
  color,
  width: 2,
  quantStep: 1 / 16,
  points: pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t: i * 8 })),
});

// ---------- a recording 2D context ----------

interface Op {
  op: string;
  args: unknown[];
}

/** 2D context stub that records every call and every assignment (as "set <property>"). */
function recCtx() {
  const ops: Op[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(state, {
    get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : (...args: unknown[]) => void ops.push({ op: k, args })),
    set: (t, k, v) => {
      t[k as string] = v;
      ops.push({ op: `set ${String(k)}`, args: [v] });
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, ops };
}

/** Values given to fillStyle / strokeStyle: the colours that were used. */
const styles = (ops: Op[]) => new Set(ops.filter((o) => o.op === 'set fillStyle' || o.op === 'set strokeStyle').map((o) => String(o.args[0])));
/** Arguments of the transform set on the context (−0 is 0). */
const matrix = (ops: Op[]) => named(ops, 'setTransform').map((o) => o.args.map((v) => Number(v) + 0));
/** What is drawn and where (no styles, no state): the same list means the same picture. */
const GEOMETRY = new Set(['moveTo', 'lineTo', 'fillRect', 'rect', 'drawImage', 'fillText', 'translate', 'scale', 'clip']);
const geometry = (ops: Op[]) => ops.filter((o) => GEOMETRY.has(o.op));
const named = (ops: Op[], name: string) => ops.filter((o) => o.op === name);

/** Colours of the interface that must not get into a frame (zone, cursor, selection, focus frame, lasso). */
const UI_COLORS = ['#f4f7fb', '#c3cad6', '#9db7e0', '#2f7df6', 'rgba(47, 125, 246, 0.2)', 'rgba(47, 125, 246, 0.55)', '#8a93a3'];

// ---------- fake canvas and delivery ----------

function fakeEnv() {
  const sizes: { width: number; height: number }[] = [];
  const canvases: (SnapshotCanvas & { ops: Op[] })[] = [];
  let t = 0;
  const env: SnapshotEnv = {
    createCanvas(width, height) {
      sizes.push({ width, height });
      const { ctx, ops } = recCtx();
      const c = { width, height, ops, getContext: () => ctx, toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['PNG!'], { type: 'image/png' })) };
      canvases.push(c);
      return c;
    },
    now: () => (t += 5),
  };
  return { env, sizes, canvases };
}

// ---------- scenes ----------

const glyph = () => normalizeWord(word('ono'), { baseline: 150, xHeight: 50 })!.glyph;

function pageWith(): { page: Page; canvas: CanvasObject; text: TextObject } {
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => 1000, () => `id${n++}`);
  const canvas = page.addCanvas({ x: 100, y: 100, w: 640, h: 420 })!;
  canvas.setStrokes([stroke([[20, 30], [200, 60], [300, 200]]), stroke([[-30, 40], [-10, 90]])]); // the second lies outside the block
  const text = page.addText({ x: 120, y: 700 })!;
  appendWord(page, text, glyph());
  page.annotations.setStrokes([stroke([[60, 640], [400, 660]], 0xd62d2dff)]);
  return { page, canvas, text };
}

const noPreviews = () => new PreviewManager();

function scene(over: Partial<SnapshotScene> & Pick<SnapshotScene, 'page'>): SnapshotScene {
  return {
    mode: 'page',
    pageCam: { x: 40, y: 20, scale: 0.9 },
    inner: IDENTITY,
    vectorObj: null,
    mix: 0,
    W,
    H,
    dpr: DPR,
    bars,
    zoneH: 0,
    previews: noPreviews(),
    ...over,
  };
}

/** What the screen draws into its canvas for the same state (App.renderMain). */
function screenOps(s: SnapshotScene) {
  const r = recCtx();
  r.ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  renderPage(r.ctx, { page: s.page, pageCam: s.pageCam, W: s.W, H: s.H, dpr: s.dpr, vectorObj: s.vectorObj, inner: s.inner, mix: s.mix, bars: s.bars, previews: s.previews, drag: null }, null);
  return r;
}

async function snapOps(s: SnapshotScene) {
  const e = fakeEnv();
  await takeSnapshot(s, e.env);
  return { ...e, ops: e.canvases[0]!.ops };
}

function canvasFocus(): SnapshotScene {
  const { page, canvas } = pageWith();
  const cam = focusFrame(canvas.bounds, W, H, bars, 0.92, PAGE_SCALE);
  // 6× deeper around the middle of the block, as after a pinch.
  const c = { x: canvas.bounds.w / 2, y: canvas.bounds.h / 2 };
  const inner = zoomAround(IDENTITY, c, { x: c.x - 40, y: c.y + 25 }, 6, CANVAS_SCALE);
  return scene({ page, mode: 'canvas', pageCam: cam, inner, vectorObj: canvas, mix: 1 });
}

function textFocus(): SnapshotScene {
  const { page, text } = pageWith();
  const cam = textFocusFrame(text.bounds, W, H, bars, PAGE_SCALE, ZONE_H);
  return scene({ page, mode: 'text', pageCam: cam, vectorObj: text, mix: 1, zoneH: ZONE_H });
}

// ---------- tests ----------

describe('size of the frame = the content area × devicePixelRatio', () => {
  it('page: the whole screen; canvas focus: the work area between the bars; text focus: down to the input zone', () => {
    const { page } = pageWith();
    expect(snapshotArea(scene({ page }))).toEqual({ x: 0, y: 0, w: W, h: H });
    expect(snapshotArea(scene({ page, mode: 'canvas' }))).toEqual(workArea(W, H, bars));
    expect(snapshotArea(scene({ page, mode: 'text', zoneH: ZONE_H }))).toEqual({ x: 0, y: 0, w: W, h: zoneRect(W, H, bars).y });
    expect(snapshotArea(scene({ page, mode: 'text', zoneH: 0 }))).toEqual({ x: 0, y: 0, w: W, h: H - bars.bottom }); // the zone is hidden by the on-screen keyboard
  });

  it('the canvas of the frame has the size in device pixels, not in CSS px', async () => {
    const { page } = pageWith();
    for (const dpr of [1, 2, 3]) {
      const e = fakeEnv();
      const shot = await takeSnapshot(scene({ page, dpr }), e.env);
      expect(e.sizes).toEqual([{ width: W * dpr, height: H * dpr }]);
      expect([shot.width, shot.height]).toEqual([W * dpr, H * dpr]);
    }
    const f = fakeEnv();
    await takeSnapshot(canvasFocus(), f.env);
    expect(f.sizes).toEqual([{ width: W * DPR, height: (H - bars.top - bars.bottom) * DPR }]);
    const t = fakeEnv();
    await takeSnapshot(textFocus(), t.env);
    expect(t.sizes).toEqual([{ width: W * DPR, height: (H - bars.bottom - ZONE_H) * DPR }]);
  });

  it('a fractional toolbar height lands on whole device pixels (content stays as sharp as on the screen)', () => {
    const box = frameBox({ x: 0, y: 64.25, w: 820, h: 1035.6 }, 2);
    for (const v of Object.values(box)) expect(Number.isInteger(v)).toBe(true);
    expect(box).toEqual({ x: 0, y: 129, w: 1640, h: 2071 });
  });

  it('an empty area is refused with a message, no canvas is made', async () => {
    const { page } = pageWith();
    const e = fakeEnv();
    await expect(takeSnapshot(scene({ page, mode: 'text', bars: { top: 64, bottom: H }, zoneH: ZONE_H }), e.env)).rejects.toThrow(/пуста/);
    expect(e.sizes).toHaveLength(0);
  });

  it('the picture of the frame is a PNG blob; its canvas is released afterwards', async () => {
    const { page } = pageWith();
    const e = fakeEnv();
    const shot = await takeSnapshot(scene({ page }), e.env);
    expect(shot.blob.type).toBe('image/png');
    expect(shot.drawMs).toBeGreaterThan(0);
    expect(shot.encodeMs).toBeGreaterThan(0);
    expect([e.canvases[0]!.width, e.canvases[0]!.height]).toEqual([0, 0]);
  });
});

describe('the camera of the frame is the camera of the screen', () => {
  it('page: the same drawing as the screen, shifted by nothing and scaled by the pixel ratio', async () => {
    // The screen shows the block from its (current) preview; the frame takes the same bitmap.
    const bmp = {} as unknown as HTMLCanvasElement;
    const previews = { bitmap: () => bmp, fresh: () => true, beginCollect: () => {}, request: () => {}, requestWarm: () => {} } as unknown as PreviewManager;
    const s = scene({ page: pageWith().page, previews });
    const snap = await snapOps(s);
    expect(matrix(snap.ops)).toEqual([[DPR, 0, 0, DPR, 0, 0]]);
    const screen = screenOps(s);
    expect(named(snap.ops, 'drawImage')).toHaveLength(1);
    expect(geometry(snap.ops).length).toBeGreaterThan(20);
    expect(geometry(snap.ops)).toEqual(geometry(screen.ops));
  });

  it('page, blocks drawn as vectors (no preview yet): the same strokes in the same places as on the screen', async () => {
    // Zoomed so far in that the screen itself draws the block from vectors (outlines cached).
    const { page, canvas } = pageWith();
    canvas.strokes.forEach((st) => canvas.outlines.get(st));
    const s = scene({ page, pageCam: { x: -200, y: -150, scale: 3 } });
    const snap = await snapOps(s);
    expect(named(snap.ops, 'drawImage')).toHaveLength(0);
    expect(geometry(snap.ops)).toEqual(geometry(screenOps(s).ops));
  });

  it('canvas focus: at the depth of the screen, the work area at the origin of the frame', async () => {
    const s = canvasFocus();
    const snap = await snapOps(s);
    const area = workArea(W, H, bars);
    expect(matrix(snap.ops)).toEqual([[DPR, 0, 0, DPR, 0, -area.y * DPR]]);
    const screen = screenOps(s);
    expect(geometry(snap.ops)).toEqual(geometry(screen.ops));
    // …and it is the depth that makes the difference: the page camera alone draws other coordinates.
    const shallow = geometry((await snapOps({ ...s, inner: IDENTITY })).ops);
    expect(shallow).not.toEqual(geometry(snap.ops));
  });

  it('canvas focus: strokes outside the block are in the frame (the page is not drawn around), as on the screen', async () => {
    const s = { ...canvasFocus(), inner: IDENTITY };
    const { ops } = await snapOps(s);
    // Exactly two strokes: the one in the block and the one left of it. Neither the other blocks nor the annotations.
    expect(named(ops, 'closePath')).toHaveLength(2);
  });

  it('text focus: the block at the camera of the screen, the page around it dimmed as on the screen', async () => {
    const s = textFocus();
    const snap = await snapOps(s);
    expect(matrix(snap.ops)).toEqual([[DPR, 0, 0, DPR, 0, 0]]);
    const screen = screenOps(s);
    expect(geometry(snap.ops)).toEqual(geometry(screen.ops));
    expect(named(snap.ops, 'fill').filter((o) => o.args[0] === 'evenodd')).toHaveLength(1); // the dimming
    expect(snap.ops).toContainEqual({ op: 'set fillStyle', args: [expect.stringMatching(/^rgba\(30, 35, 45, /)] });
  });
});

describe('no interface in the frame', () => {
  it('canvas focus: the dimming stays, the frame of the window does not', async () => {
    const s = canvasFocus();
    const snap = await snapOps(s);
    const screen = screenOps(s);
    expect(styles(screen.ops)).toContain(FOCUS_FRAME_COLOR); // control: the screen has the frame
    expect(named(screen.ops, 'strokeRect').length).toBeGreaterThan(0);
    expect(styles(snap.ops)).not.toContain(FOCUS_FRAME_COLOR);
    expect(named(snap.ops, 'strokeRect')).toHaveLength(0);
    expect(snap.ops).toContainEqual({ op: 'set fillStyle', args: [expect.stringMatching(/^rgba\(30, 35, 45, /)] });
  });

  describe('text focus: cursor, selection, input zone, pending strokes, the word sample', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });

    it('none of them is drawn, though the screen draws them all', async () => {
      const s = textFocus();
      const text = s.vectorObj as TextObject;
      const zone = zoneRect(W, H, bars);
      const tf = new TextFocus(
        {
          page: s.page,
          pageCam: s.pageCam,
          ceilingText: 'C',
          record: () => {},
          changed: () => {},
          drawFinished: () => {},
          redrawMain: () => {},
          toast: () => {},
        },
        () => zone,
        () => {},
      );
      tf.enter(text);
      // A pass in the zone that is not a word yet.
      for (const st of word('ono')) {
        const pts = st.points.map((p) => pt(p.x, p.y + zone.y + 140 - 150, p.t));
        const g = tf.down([pts[0]!])!;
        g.move(pts.slice(1), []);
        g.up();
      }
      expect(tf.pending.length).toBeGreaterThan(0);
      // The screen: the page, then the zone, the cursor (or the selection) over it.
      const screen = screenOps(s);
      tf.draw(screen.ctx, 1);
      const screenColors = styles(screen.ops);
      for (const c of ['#f4f7fb', '#c3cad6', '#9db7e0', '#2f7df6']) expect(screenColors, `the screen has ${c}`).toContain(c);

      const snap = await snapOps(s);
      const colors = styles(snap.ops);
      for (const c of UI_COLORS) expect(colors, `the frame must not have ${c}`).not.toContain(c);
      expect(named(snap.ops, 'fillText')).toHaveLength(0); // no hint text of the zone
      // Nothing in the frame lies in the area of the zone.
      expect(snapshotArea(s).h).toBeLessThanOrEqual(zone.y);
      // The pass is not a word yet: it is nowhere in the model, so the frame has what the page has.
      expect(geometry(snap.ops)).toEqual(geometry(screenOps(s).ops));
      expect(text.items).toHaveLength(1);
      vi.advanceTimersByTime(WORD_PAUSE_MS * 2); // (the timer of the pass is not ours to keep)
    });

    it('the zone itself would be seen by this test: drawInputZone leaves its colours in the recording', () => {
      const r = recCtx();
      drawInputZone(r.ctx, { x: 0, y: 900, w: W, h: ZONE_H }, [], 1);
      const colors = styles(r.ops);
      for (const c of ['#f4f7fb', '#c3cad6', '#9db7e0']) expect(colors).toContain(c);
      expect(named(r.ops, 'fillText')).toHaveLength(2); // the hint of an empty zone
    });
  });

  it('on the page nothing but content: no selection frame, handles, lasso, cursor colours', async () => {
    const { ops } = await snapOps(scene({ page: pageWith().page }));
    for (const c of UI_COLORS) expect(styles(ops)).not.toContain(c);
  });
});

describe('previews: the frame is never worse than the screen', () => {
  const bitmap = {} as unknown as HTMLCanvasElement;
  const previewsOf = (fresh: boolean, bmp: HTMLCanvasElement | undefined) =>
    ({
      bitmap: () => bmp,
      fresh: () => fresh,
      beginCollect: () => {
        throw new Error('a frame must not touch the preview queue');
      },
      request: () => {
        throw new Error('a frame must not request previews');
      },
      requestWarm: () => {
        throw new Error('a frame must not request previews');
      },
    }) as unknown as PreviewManager;
  // 0.5 × dpr 2 = density 1: the block would be drawn from a bitmap.
  const parts = pageWith();
  const base = () => scene({ page: parts.page, pageCam: { x: 40, y: 20, scale: 0.5 } });

  it('a current preview is what the screen shows: it is drawn as it is', async () => {
    const { ops } = await snapOps({ ...base(), previews: previewsOf(true, bitmap) });
    expect(named(ops, 'drawImage')).toHaveLength(1);
    expect(named(ops, 'drawImage')[0]!.args[0]).toBe(bitmap);
  });

  it('a stale preview or none: vectors, never the grey placeholder', async () => {
    for (const p of [previewsOf(false, bitmap), previewsOf(false, undefined), previewsOf(true, undefined)]) {
      const { ops } = await snapOps({ ...base(), previews: p });
      expect(named(ops, 'drawImage')).toHaveLength(0);
      expect(styles(ops)).not.toContain('#f3f5f8'); // PLACEHOLDER_BG
      expect(named(ops, 'moveTo').length).toBeGreaterThan(0);
      // The one stroke of the block inside its bounds (the other is cut off by the page), the strokes of the word and the annotation.
      expect(named(ops, 'closePath')).toHaveLength(1 + parts.text.allStrokes().length + 1);
    }
  });
});

describe('the tap changes nothing', () => {
  /** Everything about the state that a frame could disturb. */
  function fingerprint(s: SnapshotScene, h: Histories) {
    return JSON.stringify({
      pageCam: s.pageCam,
      inner: s.inner,
      mix: s.mix,
      bars: s.bars,
      focus: s.vectorObj?.id ?? null,
      blocks: s.page.live.map((b) => [b.id, b.contentHash, b.bounds, b.updatedAt, b.kind === 'canvas' ? b.revision : b.items.length]),
      annotations: s.page.annotations.strokes,
      history: [h.page.canUndo, h.page.canRedo],
      previews: s.previews.stats(),
    });
  }

  it('camera, focus, blocks, annotations, history, previews stay as they were (page, canvas focus, text focus)', async () => {
    for (const s of [scene({ page: pageWith().page }), canvasFocus(), textFocus()]) {
      const h = new Histories();
      const cam = s.pageCam;
      const inner = s.inner;
      const before = fingerprint(s, h);
      await takeSnapshot(s, fakeEnv().env);
      expect(fingerprint(s, h)).toBe(before);
      expect(s.pageCam).toBe(cam); // not even replaced
      expect(s.inner).toBe(inner);
    }
  });

  it('the draft word being typed is content (it is in the block) and stays a draft', async () => {
    const s = textFocus();
    const text = s.vectorObj as TextObject;
    text.setDraft({ kind: 'insert', index: 1, text: 'abc' });
    const before = JSON.stringify([text.items.length, text.draft]);
    const withDraft = geometry((await snapOps(s)).ops);
    expect(withDraft.filter((o) => o.op === 'fillText').map((o) => o.args[0])).toEqual(['abc']);
    expect(JSON.stringify([text.items.length, text.draft])).toBe(before);
  });
});

describe('delivery', () => {
  const file = () => new File(['x'], 'portulano-test.png', { type: 'image/png' });
  const env = (over: Partial<DeliveryEnv> = {}) => {
    const download = vi.fn();
    return { download, ...over } as DeliveryEnv & { download: ReturnType<typeof vi.fn> };
  };
  const abort = () => Object.assign(new Error('Share canceled'), { name: 'AbortError' });

  it('the system share with the file, where the browser can share files; no download then', async () => {
    const f = file();
    const share = vi.fn(async () => {});
    const canShare = vi.fn(() => true);
    const e = env({ share, canShare });
    expect(await deliverSnapshot(f, e)).toEqual({ kind: 'shared' });
    expect(canShare).toHaveBeenCalledWith({ files: [f] });
    expect(share).toHaveBeenCalledWith({ files: [f] });
    expect(e.download).not.toHaveBeenCalled();
  });

  it('no share, or no share of files: a download', async () => {
    const f = file();
    const a = env();
    expect(await deliverSnapshot(f, a)).toEqual({ kind: 'downloaded' });
    expect(a.download).toHaveBeenCalledWith(f);
    const share = vi.fn(async () => {});
    const b = env({ share, canShare: () => false });
    expect(await deliverSnapshot(f, b)).toEqual({ kind: 'downloaded' });
    expect(share).not.toHaveBeenCalled();
    expect(b.download).toHaveBeenCalledWith(f);
    const c = env({ share }); // share exists, canShare does not
    expect(await deliverSnapshot(f, c)).toEqual({ kind: 'downloaded' });
    expect(share).not.toHaveBeenCalled();
  });

  it('the author closes the system window: cancelled, no error, no download', async () => {
    const e = env({ share: async () => Promise.reject(abort()), canShare: () => true });
    expect(await deliverSnapshot(file(), e)).toEqual({ kind: 'cancelled' });
    expect(e.download).not.toHaveBeenCalled();
  });

  it('share refused by the browser (the tap is too old): the frame is downloaded, the reason is kept', async () => {
    const e = env({ share: async () => Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' })), canShare: () => true });
    const f = file();
    expect(await deliverSnapshot(f, e)).toEqual({ kind: 'downloaded', reason: 'not allowed' });
    expect(e.download).toHaveBeenCalledWith(f);
  });

  it('file name: portulano-<date-time>.png', () => {
    expect(snapshotFileName(new Date(2026, 10, 27, 14, 30, 5))).toBe('portulano-2026-11-27-143005.png');
    expect(snapshotFileName(new Date(2026, 0, 2, 3, 4, 9))).toBe('portulano-2026-01-02-030409.png');
  });
});

describe('the button "Показать"', () => {
  function fakeButton() {
    const handlers: (() => void)[] = [];
    const classes = new Set<string>();
    const el = {
      disabled: false,
      addEventListener: (_: string, h: () => void) => void handlers.push(h),
      classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) },
    };
    return { el: el as unknown as HTMLButtonElement, click: () => handlers[0]!(), classes, raw: el };
  }

  function make(delivery: DeliveryEnv, sc: SnapshotScene | null = scene({ page: pageWith().page })) {
    const b = fakeButton();
    const messages: string[] = [];
    let redraws = 0;
    const e = fakeEnv();
    const button = new ShowButton(b.el, () => sc, (m) => messages.push(m), () => redraws++, e.env, () => delivery);
    return { b, button, messages, redraws: () => redraws, e };
  }

  it('shares the frame, reports it, remembers size, time and delivery for the diagnostics, redraws the screen once', async () => {
    const share = vi.fn(async (_: ShareData) => {});
    const m = make({ share, canShare: () => true, download: vi.fn() });
    await m.button.show();
    const sent = share.mock.calls[0]![0].files![0]!;
    expect(sent.name).toMatch(/^portulano-\d{4}-\d{2}-\d{2}-\d{6}\.png$/);
    expect(sent.type).toBe('image/png');
    expect(m.button.last).toMatchObject({ width: W * DPR, height: H * DPR, bytes: sent.size, delivery: 'shared', name: sent.name });
    expect(m.messages).toEqual(['Кадр отдан']);
    expect(m.redraws()).toBe(1);
    expect(m.b.raw.disabled).toBe(false);
  });

  it('cancelling the system window is not an error', async () => {
    const m = make({ share: async () => Promise.reject(Object.assign(new Error('x'), { name: 'AbortError' })), canShare: () => true, download: vi.fn() });
    await m.button.show();
    expect(m.messages).toEqual(['Отправка кадра отменена']);
    expect(m.button.last?.delivery).toBe('cancelled');
  });

  it('a second tap while the frame is being made is ignored', async () => {
    const share = vi.fn(async () => {});
    const m = make({ share, canShare: () => true, download: vi.fn() });
    const first = m.button.show();
    expect(m.b.raw.disabled).toBe(true);
    await m.button.show();
    await first;
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('nothing to show (the page is not loaded): nothing happens', async () => {
    const download = vi.fn();
    const m = make({ download }, null);
    await m.button.show();
    expect(m.messages).toEqual([]);
    expect(m.e.sizes).toHaveLength(0);
    expect(download).not.toHaveBeenCalled();
  });

  it('a frame that cannot be made is reported, the button works again', async () => {
    const m = make({ download: vi.fn() }, scene({ page: pageWith().page, mode: 'text', bars: { top: 64, bottom: H }, zoneH: ZONE_H }));
    await m.button.show();
    expect(m.messages[0]).toMatch(/^Кадр не получился: .*пуста/);
    expect(m.button.last?.delivery).toBe('failed');
    expect(m.b.raw.disabled).toBe(false);
  });

  it('visible only with a page shown and a show going on', () => {
    const m = make({ download: vi.fn() });
    const visible = (ready: boolean, live: boolean) => {
      m.button.setVisible(ready);
      m.button.setLive(live);
      return !m.b.classes.has('hidden');
    };
    expect([visible(false, false), visible(true, false), visible(false, true), visible(true, true), visible(true, false)]).toEqual([false, false, false, true, false]);
    // a change of the page keeps what is known about the show
    m.button.setLive(true);
    m.button.setVisible(true);
    expect(m.b.classes.has('hidden')).toBe(false);
  });

  it('while "Поделиться кадром" is running, a frame asked for the relay is not taken and nothing is reported', async () => {
    const share = vi.fn(async () => {});
    const m = make({ share, canShare: () => true, download: vi.fn() });
    const first = m.button.show();
    expect(await m.button.capture()).toBeNull();
    await first;
    expect([m.e.sizes.length, m.messages, m.b.raw.disabled]).toEqual([1, ['Кадр отдан'], false]);
  });
});

describe('diagnostics line of the last frame', () => {
  const last: LastSnapshot = {
    at: new Date(2026, 10, 27, 14, 30, 5),
    name: 'portulano-2026-11-27-143005.png',
    width: 1640,
    height: 2360,
    bytes: 421888,
    drawMs: 83.4,
    encodeMs: 211.6,
    delivery: 'downloaded',
  };

  it('size, PNG size, times, delivery', () => {
    expect(snapshotLine(null)).toBe('Последний кадр: нет');
    expect(snapshotLine(last)).toBe('Последний кадр: 1640×2360 px, 412.0 КБ, рисование 83 мс + PNG 212 мс; скачан');
    expect(snapshotLine({ ...last, delivery: 'cancelled' })).toContain('отменён');
  });

  it('is in the text of the diagnostics panel', () => {
    const state = {
      diag: new Diagnostics(),
      block: null,
      page: null,
      previews: { count: 0, bytes: 0, queued: 0, building: null },
      pageScale: 1,
      innerScale: 1,
      focusStrokes: 0,
      annotationStrokes: 0,
      session: null,
      deviceId: 'd',
      errors: [],
    };
    expect(diagText(0, { ...state, snapshot: last })).toContain('Последний кадр: 1640×2360 px, 412.0 КБ');
    expect(diagText(0, state)).toContain('Последний кадр: нет');
  });
});
