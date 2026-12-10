// Step 3.1: the text block (Р-6.3, Р-6.5, М-11) — object, flow file, storage,
// .wbpage, history, ceiling, "Выбор" width handles, text focus and its zone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { readWbpage, writeWbpage, WbpageError } from '../src/format/wbpage';
import { readZip, writeZip } from '../src/format/zip';
import { appendWord, createText, deleteBlock, moveBlock, resizeBlock } from '../src/model/edits';
import { FLOW_VERSION, encodeFlow, flowKey, flowRefFor, parseFlow } from '../src/model/flowFormat';
import { MAX_PAGE_SIDE } from '../src/model/growth';
import { fnv1a64 } from '../src/model/hash';
import { Histories, History, type Command } from '../src/model/history';
import { normalizeWord } from '../src/model/inkNormalize';
import { Page, parseManifest, serializeManifest, type Block, type StoredPage } from '../src/model/page';
import { PageSession } from '../src/app/session';
import type { PageStore } from '../src/app/storage';
import type { PageObject, RenderLod } from '../src/model/pageObject';
import { BASELINE, LINE_HEIGHT, NEW_TEXT_W, SPACE_WIDTH, TEXT_PAD_X, type InkGlyph } from '../src/model/textFlow';
import { TextObject } from '../src/model/textObject';
import { WORD_PAUSE_MS } from '../src/model/wordPause';
import type { PenHost } from '../src/app/penTools';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import { TextFocus } from '../src/app/textFocus';
import { PAGE_SCALE } from '../src/view/camera';
import { TEXT_FOCUS_MARGIN, ZONE_BASELINE, ZONE_H, ZONE_X_HEIGHT, revealEnd, scrollText, textFocusFrame, zoneRect } from '../src/view/layout';
import { WIDTH_HANDLES, handlePoints, selectTarget } from '../src/view/selection';
import { word } from './helpers/handwriting';

const dec = new TextDecoder();

/** A normalized glyph of a synthetic word. */
const glyph = (w = 'ono'): InkGlyph => normalizeWord(word(w), { baseline: 150, xHeight: 50 })!.glyph;
/** A glyph of an exact width (one stroke). */
const wide = (width: number): InkGlyph => ({
  type: 'ink',
  width,
  strokes: [{ tool: 0, color: 0x1d1d1fff, width: 2, quantStep: 1 / 128, points: [{ x: 0, y: -10, pressure: 0.5, t: 0 }, { x: width, y: 0, pressure: 0.5, t: 8 }] }],
});

function setup() {
  let t = 1000;
  const clock = () => (t += 1);
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, clock, () => `id${n++}`);
  return { page, clock };
}

function mockCtx() {
  const calls: string[] = [];
  const ctx = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? () => void calls.push(k) : undefined), set: () => true }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe('TextObject implements PageObject (Р-6.5)', () => {
  it('a new block: NEW_TEXT_W wide, one line high, centred on the tap; record with inkRef and flowRef', () => {
    const { page } = setup();
    const { obj } = createText(page, { x: 500, y: 300 })!;
    const o: PageObject = obj;
    expect(o.kind).toBe('text');
    expect(o.bounds).toEqual({ x: 500 - NEW_TEXT_W / 2, y: 300 - LINE_HEIGHT / 2, w: NEW_TEXT_W, h: LINE_HEIGHT });
    const r = obj.record();
    expect(r.inkRef).toBe(`objects/${obj.id}.ink`);
    expect(r.flowRef).toBe(flowRefFor(obj.id));
    expect(o.indexFragments()).toEqual([]);
    expect(o.hitTest({ x: 500, y: 300 })).toBe(true);
    page.deleteObject(obj);
    expect(o.hitTest({ x: 500, y: 300 })).toBe(false);
  });

  it('height follows the content; setBounds sets x, y, w and ignores h; a width change re-lays out', () => {
    const o = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 200, h: 999 }, z: 0, updatedAt: 0 });
    expect(o.bounds.h).toBe(LINE_HEIGHT);
    o.setItems([wide(60), wide(60), wide(60)]);
    expect(o.bounds.h).toBe(2 * LINE_HEIGHT);
    o.setBounds({ x: 5, y: 6, w: 1000, h: 1 });
    expect(o.bounds).toEqual({ x: 5, y: 6, w: 1000, h: LINE_HEIGHT });
    o.setBounds({ x: 5, y: 6, w: 100, h: 1 });
    expect(o.bounds.h).toBe(3 * LINE_HEIGHT);
    expect(o.heightFor(1000)).toBe(LINE_HEIGHT);
  });

  it('contentHash changes with every flow edit and only with it (not on move, width, delete)', () => {
    const o = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 200, h: 0 }, z: 0, updatedAt: 0 });
    const h0 = o.contentHash;
    o.setBounds({ x: 50, y: 50, w: 300, h: 0 });
    o.markDeleted();
    o.restore();
    expect(o.contentHash).toBe(h0);
    o.setItems([glyph()]);
    const h1 = o.contentHash;
    expect(h1).not.toBe(h0);
    o.setItems([glyph(), glyph('dolly')]);
    expect(o.contentHash).not.toBe(h1);
    o.setItems([glyph()]);
    expect(o.contentHash).toBe(h1); // the same flow → the same hash
    expect(h1).toBe(fnv1a64(new Uint8Array([...o.encode(), ...o.encodeFlow()])));
  });

  it('.ink holds the strokes of all words in flow order; the flow file holds ranges and widths', () => {
    const o = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0 });
    const g1 = glyph('ono');
    const g2 = glyph('dolly');
    o.setItems([g1, g2]);
    expect(o.encode()).toEqual(encodeInk([...g1.strokes, ...g2.strokes]));
    expect(JSON.parse(dec.decode(o.encodeFlow()))).toEqual({
      version: FLOW_VERSION,
      lineHeight: LINE_HEIGHT,
      baseline: BASELINE,
      items: [
        { type: 'ink', first: 0, count: g1.strokes.length, width: g1.width },
        { type: 'ink', first: g1.strokes.length, count: g2.strokes.length, width: g2.width },
      ],
    });
  });

  it('render: ruled lines and every stroke as vectors; tiny scale draws bars (LOD), no strokes', () => {
    const o = new TextObject({ id: 'a', bounds: { x: 0, y: 0, w: 480, h: 0 }, z: 0, updatedAt: 0 });
    const g = glyph('dolly');
    o.setItems([g, g]);
    const lod = (scale: number): RenderLod => ({ cam: { x: 0, y: 0, scale }, clip: { x: 0, y: 0, w: 4000, h: 4000 }, mode: 'preview' });
    const a = mockCtx();
    expect(o.render(a.ctx, lod(1))).toBe(2 * g.strokes.length);
    expect(a.calls).toContain('fill');
    const b = mockCtx();
    expect(o.render(b.ctx, lod(0.05))).toBe(0);
    expect(b.calls.filter((c) => c === 'fillRect').length).toBeGreaterThanOrEqual(3); // background + 2 bars
    const c = mockCtx();
    expect(o.render(c.ctx, { ...lod(1), clip: { x: 0, y: 2000, w: 100, h: 100 } })).toBe(0); // culled
  });
});

describe('flow file (parseFlow)', () => {
  const g = glyph();
  const flow = encodeFlow([g, { type: 'text', text: 'слово' }, g]);
  const strokes = decodeInk(encodeInk([...g.strokes, ...g.strokes]));

  it('restores the words and their order (typed words too)', () => {
    const items = parseFlow(flow, strokes);
    expect(items.map((i) => i.type)).toEqual(['ink', 'text', 'ink']);
    expect(items[1]).toEqual({ type: 'text', text: 'слово' });
    expect(items[2]!.type === 'ink' && items[2]!.strokes).toEqual(strokes.slice(g.strokes.length));
  });

  it('rejects another version, other line metrics, ranges that do not cover the .ink exactly', () => {
    const edit = (f: (o: Record<string, unknown>) => void) => {
      const o = JSON.parse(dec.decode(flow)) as Record<string, unknown>;
      f(o);
      return () => parseFlow(new TextEncoder().encode(JSON.stringify(o)), strokes);
    };
    expect(edit((o) => (o.version = 2))).toThrow(/version/);
    expect(edit((o) => (o.lineHeight = 40))).toThrow(/line metrics/);
    expect(edit((o) => ((o.items as Record<string, unknown>[])[2]!.first = 0))).toThrow(/first/);
    expect(edit((o) => (o.items = []))).toThrow(/belong to no word/);
    expect(edit((o) => ((o.items as Record<string, unknown>[])[0]!.type = 'shape'))).toThrow(/unknown/);
    expect(() => parseFlow(new Uint8Array([1, 2]), [])).toThrow(/JSON/);
    expect(() => parseFlow(flow, strokes.slice(1))).toThrow();
  });
});

describe('text block on the page: storage, tombstone, broken (as canvas)', () => {
  function pageWithText() {
    const { page } = setup();
    const c = page.addCanvas({ x: 0, y: 0, w: 640, h: 420 })!;
    c.addStroke(wide(10).strokes[0]!);
    const t = page.addText({ x: 0, y: 500 })!;
    appendWord(page, t, glyph('ono'));
    appendWord(page, t, glyph('dolly'));
    const dead = page.addText({ x: 0, y: 700 })!;
    appendWord(page, dead, glyph('pypy'));
    page.deleteObject(dead);
    return { page, t, dead };
  }

  it('toStored has .ink and flow of every text block (tombstones too); fromStored restores words, bounds, hash', () => {
    const { page, t, dead } = pageWithText();
    const s = page.toStored();
    expect(s.inks.get(flowKey(t.id))).toEqual(t.encodeFlow());
    expect(s.inks.get(flowKey(dead.id))).toEqual(dead.encodeFlow());
    const back = Page.fromStored({ manifest: parseManifest(serializeManifest(s.manifest)), inks: s.inks });
    expect(back.toManifest()).toEqual(page.toManifest());
    const bt = back.find(t.id) as TextObject;
    expect(bt.kind).toBe('text');
    expect(bt.items).toHaveLength(2);
    expect(bt.bounds).toEqual(t.bounds);
    expect(bt.contentHash).toBe(t.contentHash);
    expect(back.find(dead.id)!.deleted).toBe(true);
    expect((back.find(dead.id) as TextObject).items).toHaveLength(1); // its content is kept
  });

  it('a broken flow: reported, the block is read-only and BOTH byte strings are kept; its height is the stored one', () => {
    const { page, t } = pageWithText();
    const s = page.toStored();
    const garbage = new TextEncoder().encode('{"version":99}');
    s.inks.set(flowKey(t.id), garbage);
    const errors: string[] = [];
    const back = Page.fromStored(s, errors);
    const bt = back.find(t.id) as TextObject;
    expect(errors.some((e) => e.includes(t.id))).toBe(true);
    expect(bt.broken).toBeTruthy();
    expect(bt.bounds).toEqual(t.bounds);
    expect(() => bt.setItems([])).toThrow(/read-only/);
    expect(appendWord(back, bt, glyph())).toBeNull();
    const again = back.toStored();
    expect(again.inks.get(flowKey(t.id))).toBe(garbage);
    expect(again.inks.get(t.id)).toBe(s.inks.get(t.id));
  });

  it('missing .ink and flow → an empty block', () => {
    const { page, t } = pageWithText();
    const s = page.toStored();
    s.inks.delete(t.id);
    s.inks.delete(flowKey(t.id));
    const bt = Page.fromStored(s).find(t.id) as TextObject;
    expect(bt.broken).toBeUndefined();
    expect(bt.items).toEqual([]);
  });

  it('.wbpage: export → import → export is byte-for-byte equal; the archive has objects/<id>.flow.json', async () => {
    const { page, t, dead } = pageWithText();
    const first = writeWbpage(page.toStored());
    const files = await readZip(first);
    expect(files.get(`objects/${t.id}.flow.json`)).toEqual(t.encodeFlow());
    expect(files.get(`objects/${dead.id}.flow.json`)).toEqual(dead.encodeFlow());
    const manifest = JSON.parse(dec.decode(files.get('manifest.json')));
    expect(manifest.objects.find((o: { id: string }) => o.id === t.id).flowRef).toBe(`objects/${t.id}.flow.json`);
    const errors: string[] = [];
    const back = Page.fromStored(await readWbpage(first), errors);
    expect(errors).toEqual([]);
    expect(writeWbpage(back.toStored())).toEqual(first);
    expect((back.find(t.id) as TextObject).items).toHaveLength(2);
  });

  it('.wbpage: a live text block without its flow file is rejected; a tombstone without it is accepted', async () => {
    const { page, t, dead } = pageWithText();
    const files = await readZip(writeWbpage(page.toStored()));
    const without = (name: string) => writeZip([...files].filter(([n]) => n !== name).map(([n, d]) => ({ name: n, data: d })));
    await expect(readWbpage(without(`objects/${t.id}.flow.json`))).rejects.toThrow(WbpageError);
    const s = await readWbpage(without(`objects/${dead.id}.flow.json`));
    expect(s.inks.has(flowKey(dead.id))).toBe(false);
  });

  it('.wbpage: a broken flow survives the round trip unchanged', async () => {
    const { page, t } = pageWithText();
    const s = page.toStored();
    const garbage = new Uint8Array([0x7b, 0x7d]);
    s.inks.set(flowKey(t.id), garbage);
    const back = Page.fromStored(await readWbpage(writeWbpage(s)), []);
    expect((back.find(t.id) as TextObject).broken).toBeTruthy();
    const second = writeWbpage(back.toStored());
    expect((await readZip(second)).get(`objects/${t.id}.flow.json`)).toEqual(garbage);
    expect(writeWbpage(Page.fromStored(await readWbpage(second), []).toStored())).toEqual(second);
  });

  it('.wbpage: an object id ending in .flow is rejected (it would collide with a flow key)', async () => {
    const { page } = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const s = page.toStored();
    const m = { ...s.manifest, objects: s.manifest.objects.map((o) => ({ ...o, id: 'x.flow', inkRef: 'objects/x.ink' })) };
    const inks = new Map([...s.inks].map(([k, v]) => [k === 'id0' ? 'x.flow' : k, v] as const));
    await expect(readWbpage(writeWbpage({ manifest: m, inks }))).rejects.toThrow(/\.flow/);
  });
});

describe('history: word insert in the block, create/width/move/delete on the page (Р-6.10)', () => {
  const snap = (o: Block) => ({ hash: o.contentHash, bounds: { ...o.bounds }, deleted: o.deleted });

  function check(o: Block, act: () => Command | null) {
    const h = new History();
    const before = snap(o);
    const cmd = act()!;
    expect(cmd).not.toBeNull();
    h.push(cmd);
    const after = snap(o);
    h.undo();
    expect(snap(o)).toEqual(before);
    h.redo();
    expect(snap(o)).toEqual(after);
    return { before, after };
  }

  it('inserting a word is one step: undo removes it (hash and height as before), redo brings it back', () => {
    const { page } = setup();
    const t = page.addText({ x: 0, y: 0 }, 120)!;
    appendWord(page, t, wide(80));
    const { before, after } = check(t, () => appendWord(page, t, wide(80)));
    expect(after.hash).not.toBe(before.hash);
    expect(after.bounds.h).toBe(2 * LINE_HEIGHT);
    expect(before.bounds.h).toBe(LINE_HEIGHT);
  });

  it('create, move, width change and delete of a text block are page steps', () => {
    const { page } = setup();
    const c = createText(page, { x: 0, y: 0 })!;
    const t = c.obj;
    expect(page.live).toContain(t);
    c.cmd.undo();
    expect(page.live).not.toContain(t);
    c.cmd.redo();
    for (let i = 0; i < 4; i++) appendWord(page, t, wide(100));
    check(t, () => moveBlock(t, { ...t.bounds, x: 300 }));
    const { before, after } = check(t, () => resizeBlock(t, { ...t.bounds, w: 150 }));
    expect(after.hash).toBe(before.hash); // width is not content
    expect(after.bounds.h).toBeGreaterThan(before.bounds.h);
    check(t, () => deleteBlock(page, t));
  });

  it('Histories: the block history is separate from the page and from canvases', () => {
    const hs = new Histories();
    const text = { id: 'x', kind: 'text' };
    const canvas = { id: 'x', kind: 'canvas' };
    expect(hs.peek(text)).toBeUndefined();
    hs.of(text).push({ target: 'x', undo() {}, redo() {} });
    expect(hs.peek(text)!.canUndo).toBe(true);
    expect(hs.of(canvas).canUndo).toBe(false);
    expect(hs.page.canUndo).toBe(false);
    hs.clear();
    expect(hs.peek(text)).toBeUndefined();
  });
});

describe('page ceiling when the block grows (Р-6.2)', () => {
  it('a word that would push the page past the ceiling is not inserted; a creation past it is refused', () => {
    const { page } = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 120)!; // bottom exactly at the ceiling
    expect(appendWord(page, t, wide(80))).not.toBeNull();
    const hash = t.contentHash;
    expect(appendWord(page, t, wide(80))).toBeNull(); // would need a second line
    expect(t.contentHash).toBe(hash);
    expect(t.items).toHaveLength(1);
    expect(page.addText({ x: 0, y: MAX_PAGE_SIDE })).toBeNull();
    expect(createText(page, { x: 0, y: MAX_PAGE_SIDE + 100 })).toBeNull();
  });
});

// ---- UI: width handles, text focus ----

const pt = (x: number, y: number, t = 0): InputPoint => ({ x, y, pressure: 0.5, t, pointerType: 'pen' });

function fakeHost(page: Page, log: { cmd: Command; scope?: Block }[], toasts: string[] = []): SelectHost {
  const host: PenHost = {
    page,
    pageCam: { x: 0, y: 0, scale: 1 },
    ceilingText: 'C',
    record: (cmd, scope) => void (cmd && log.push({ cmd, scope })),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: (m) => void toasts.push(m),
  };
  return { ...host, canvasHistory: () => undefined, resized: () => {}, enterFocus: () => {}, deleted: () => {} };
}

describe('"Выбор": a text block has only the left/right handles, which change the width', () => {
  const fakeEl = () => ({ appendChild() {}, classList: { toggle() {} }, style: {}, offsetWidth: 0, offsetHeight: 0 }) as unknown as HTMLElement;
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('handles: w and e only, active even on a one-line block', () => {
    const r = { x: 0, y: 0, w: 300, h: 20 };
    expect(handlePoints(r, WIDTH_HANDLES).map((h) => h.handle)).toEqual(['w', 'e']);
    expect(handlePoints(r).map((h) => h.handle)).not.toContain('e'); // the default rule hides side handles of a low block
    const cam = { x: 0, y: 0, scale: 1 };
    expect(selectTarget({ x: 300, y: 20 }, cam, r, () => undefined, 22, WIDTH_HANDLES)).toEqual({ kind: 'handle', handle: 'e' });
    expect(selectTarget({ x: 300, y: 0 }, cam, r, () => undefined, 22, WIDTH_HANDLES)).toEqual({ kind: 'handle', handle: 'e' });
  });

  it('dragging the right handle narrows the block; the height follows; one page step', () => {
    const { page } = setup();
    const t = page.addText({ x: 0, y: 0 }, 400)!;
    for (let i = 0; i < 3; i++) appendWord(page, t, wide(100));
    expect(t.bounds.h).toBe(LINE_HEIGHT);
    const log: { cmd: Command; scope?: Block }[] = [];
    const tool = new SelectTool(fakeHost(page, log), fakeEl());
    tool.down(pt(200, 10)).up(); // select
    const g = tool.down(pt(400, LINE_HEIGHT / 2)); // the e handle
    g.move([pt(250, LINE_HEIGHT / 2)], []);
    expect(tool.override!.rect.h).toBe(2 * LINE_HEIGHT); // drawn re-laid-out while dragging
    g.up();
    expect(t.bounds).toEqual({ x: 0, y: 0, w: 250, h: 2 * LINE_HEIGHT });
    expect(log).toHaveLength(1);
    expect(log[0]!.scope).toBeUndefined();
  });

  it('a narrower width that would grow the block past the ceiling is refused with a toast', () => {
    const { page } = setup();
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 400)!;
    appendWord(page, t, wide(150));
    appendWord(page, t, wide(150));
    const log: { cmd: Command; scope?: Block }[] = [];
    const toasts: string[] = [];
    const tool = new SelectTool(fakeHost(page, log, toasts), fakeEl());
    tool.select(t);
    const g = tool.down(pt(400, MAX_PAGE_SIDE - LINE_HEIGHT / 2));
    g.move([pt(200, MAX_PAGE_SIDE - LINE_HEIGHT / 2)], []);
    g.up();
    expect(t.bounds.w).toBe(400);
    expect(log).toHaveLength(0);
    expect(toasts).toHaveLength(1);
  });
});

describe('text focus: framing, scroll, zone (Р-6.6, Р-5.4)', () => {
  const W = 1024;
  const H = 768;
  const bars = { top: 64, bottom: 80 };

  it('frames the block by width above the zone; a tall block is shown at its end', () => {
    const r = { x: 100, y: 200, w: 480, h: LINE_HEIGHT };
    const cam = textFocusFrame(r, W, H, bars, PAGE_SCALE);
    expect(r.w * cam.scale).toBeCloseTo(W * 0.92, 6);
    expect(r.x * cam.scale + cam.x).toBeCloseTo((W - r.w * cam.scale) / 2, 6);
    expect(r.y * cam.scale + cam.y).toBeCloseTo(bars.top + TEXT_FOCUS_MARGIN, 6);
    const tall = { ...r, h: 40 * LINE_HEIGHT };
    const c2 = textFocusFrame(tall, W, H, bars, PAGE_SCALE);
    const bottom = (tall.y + tall.h) * c2.scale + c2.y;
    expect(bottom).toBeCloseTo(H - bars.bottom - ZONE_H - TEXT_FOCUS_MARGIN, 6);
    expect(zoneRect(W, H, bars)).toEqual({ x: 0, y: H - bars.bottom - ZONE_H, w: W, h: ZONE_H });
  });

  it('one-finger scroll is vertical and clamped; a short block does not scroll; revealEnd shows the new line', () => {
    const r = { x: 0, y: 0, w: 480, h: LINE_HEIGHT };
    const cam = textFocusFrame(r, W, H, bars, PAGE_SCALE);
    expect(scrollText(cam, r, 300, H, bars)).toEqual(cam);
    const tall = { ...r, h: 30 * LINE_HEIGHT };
    const c = textFocusFrame(tall, W, H, bars, PAGE_SCALE);
    const down = scrollText(c, tall, 1e6, H, bars);
    expect(down.x).toBe(c.x);
    expect(down.y).toBeCloseTo(bars.top + TEXT_FOCUS_MARGIN, 6); // top-aligned at most
    expect(scrollText(down, tall, -1e6, H, bars).y).toBeCloseTo(c.y, 6); // end-aligned at least
    const grown = { ...r, h: 6 * LINE_HEIGHT };
    const rev = revealEnd(cam, grown, H, bars);
    expect((grown.y + grown.h) * rev.scale + rev.y).toBeCloseTo(H - bars.bottom - ZONE_H - TEXT_FOCUS_MARGIN, 6);
    expect(revealEnd(cam, r, H, bars)).toBe(cam);
  });

  describe('TextFocus controller', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const zone = { x: 0, y: 500, w: 1000, h: ZONE_H };

    function make() {
      const { page } = setup();
      const t = page.addText({ x: 0, y: 0 })!;
      const log: { cmd: Command; scope?: Block }[] = [];
      const toasts: string[] = [];
      const grown: Block[] = [];
      const tf = new TextFocus(fakeHost(page, log, toasts), () => zone, (o) => grown.push(o));
      tf.enter(t);
      return { page, t, tf, log, toasts, grown };
    }

    /** One stroke of a word written in the zone (screen coordinates). */
    function write(tf: TextFocus, strokes: Stroke[]) {
      for (const s of strokes) {
        const pts = s.points.map((p) => pt(p.x, p.y + zone.y + ZONE_BASELINE - 150, p.t));
        const g = tf.down([pts[0]!])!;
        expect(g).not.toBeNull();
        g.move(pts.slice(1), []);
        g.up();
      }
    }

    it('strokes in the zone become one word after the pause, appended to the end as one step of the block', () => {
      const { t, tf, log, grown } = make();
      write(tf, word('ono'));
      expect(tf.pending.length).toBe(word('ono').length);
      vi.advanceTimersByTime(WORD_PAUSE_MS - 1);
      expect(t.items).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(t.items).toHaveLength(1);
      expect(log).toHaveLength(1);
      expect(log[0]!.scope).toBe(t);
      expect(grown).toEqual([t]);
      write(tf, word('dolly', { h: ZONE_X_HEIGHT })); // written at the guides' x-height: twice as large would split at the gaps (step 3.3)
      vi.advanceTimersByTime(WORD_PAUSE_MS);
      expect(t.items).toHaveLength(2);
      // The space between words is automatic: the second word starts SPACE_WIDTH after the first.
      expect(t.layout.placed[1]!.x).toBeCloseTo(TEXT_PAD_X + (t.items[0] as InkGlyph).width + SPACE_WIDTH, 9);
      // Normalized: the zone x-height becomes the line x-height.
      const n = normalizeWord(word('dolly', { h: ZONE_X_HEIGHT }).map((s) => ({ ...s, points: s.points.map((p) => ({ ...p, y: p.y + ZONE_BASELINE - 150 })) })), {
        baseline: ZONE_BASELINE,
        xHeight: ZONE_X_HEIGHT,
      })!;
      expect((t.items[1] as InkGlyph).width).toBeCloseTo(n.glyph.width, 6);
      log[1]!.cmd.undo();
      expect(t.items).toHaveLength(1);
    });

    it('the pen outside the zone does nothing; exit inserts the unfinished word at once, the timer adds nothing more', () => {
      const { t, tf } = make();
      expect(tf.down([pt(100, 100)])).toBeNull();
      write(tf, word('ono'));
      tf.exit();
      expect(t.items).toHaveLength(1);
      expect(tf.block).toBeNull();
      vi.advanceTimersByTime(WORD_PAUSE_MS * 2);
      expect(t.items).toHaveLength(1);
    });

    it('session switch (exit before the pause ends): the unfinished word lands in the block and in the saved page', async () => {
      const { page } = setup();
      const t = page.addText({ x: 0, y: 0 })!;
      const saved: StoredPage[] = [];
      const store = { savePage: async (p: StoredPage) => void saved.push(p) } as unknown as PageStore;
      const session = new PageSession(page, store, (e) => {
        throw e;
      });
      const host = fakeHost(page, []);
      // As in the app: record() marks the target for saving.
      const tf = new TextFocus({ ...host, record: (cmd) => cmd && session.objectChanged(cmd.target) }, () => zone, () => {});
      tf.enter(t);
      write(tf, word('ono'));
      vi.advanceTimersByTime(WORD_PAUSE_MS - 1); // the pause has not ended
      expect(t.items).toHaveLength(0);
      tf.exit(); // App.setSession: text.exit(), then the left session is flushed
      await session.flush();
      expect(t.items).toHaveLength(1);
      expect(saved).toHaveLength(1);
      const flow = saved[0]!.inks.get(flowKey(t.id))!;
      expect(parseFlow(flow, decodeInk(saved[0]!.inks.get(t.id)!))).toHaveLength(1);
      expect(saved[0]!.manifest.objects.find((o) => o.id === t.id)!.contentHash).toBe(t.contentHash);
    });

    it('a refused word (page ceiling) shows a toast; a broken block refuses the pen', () => {
      const { page } = setup();
      page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
      const t = page.addText({ x: 0, y: MAX_PAGE_SIDE - LINE_HEIGHT }, 160)!;
      appendWord(page, t, wide(140));
      const log: { cmd: Command; scope?: Block }[] = [];
      const toasts: string[] = [];
      const tf = new TextFocus(fakeHost(page, log, toasts), () => zone, () => {});
      tf.enter(t);
      write(tf, word('ono'));
      vi.advanceTimersByTime(WORD_PAUSE_MS);
      expect(t.items).toHaveLength(1);
      expect(log).toHaveLength(0);
      expect(toasts[0]).toMatch(/не вставлено/);
      const broken = new TextObject({ id: 'b', bounds: { x: 0, y: 0, w: 200, h: 48 }, z: 0, updatedAt: 0, broken: 'x' });
      tf.enter(broken);
      expect(tf.down([pt(10, zone.y + 10)])).not.toBeNull();
      expect(toasts).toHaveLength(2);
    });

    it('double-tap leaves focus outside the block and outside the zone only', () => {
      const { tf } = make();
      const cam = { x: 0, y: 0, scale: 1 };
      expect(tf.exitsOnDoubleTap({ x: 10, y: 10 }, cam)).toBe(false); // on the block
      expect(tf.exitsOnDoubleTap({ x: 10, y: zone.y + 10 }, cam)).toBe(false); // in the zone
      expect(tf.exitsOnDoubleTap({ x: 10, y: 300 }, cam)).toBe(true);
    });
  });
});

describe('docs/wbpage-format.md documents the text block', () => {
  it('manifest field flowRef, the flow fields, and its example is a valid flow written in the app field order', async () => {
    const { projectRoot, readText } = await import('../build/pwaBuild.mjs');
    const doc = readText(`${projectRoot()}/docs/wbpage-format.md`);
    for (const k of ['flowRef', 'version', 'lineHeight', 'baseline', 'items']) expect(doc, k).toContain(`| \`${k}\` |`);
    expect(doc).toContain('objects/<id>.flow.json');
    const example = doc.split('\n').find((l) => l.startsWith('{"version":1'))!;
    const s = wide(1).strokes[0]!;
    const items = parseFlow(new TextEncoder().encode(example), Array.from({ length: 8 }, () => s));
    expect(items.map((i) => i.type === 'ink' && i.strokes.length)).toEqual([3, 5]);
    const again = dec.decode(encodeFlow(items.map((i) => (i.type === 'ink' ? { ...i } : i))));
    expect(again).toBe(example);
  });
});
