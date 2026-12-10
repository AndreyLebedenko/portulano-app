import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stroke } from '../src/ink/stroke';
import { deleteSelected, moveSelected } from '../src/ink/lasso';
import type { InputPoint } from '../src/input/types';
import { AnnotationLayer } from '../src/model/annotations';
import { CanvasObject } from '../src/model/canvasObject';
import { createBlock, deleteBlock, moveBlock, resizeBlock, strokesEdit } from '../src/model/edits';
import { fnv1a64 } from '../src/model/hash';
import { HISTORY_DEPTH, Histories, History, type Command } from '../src/model/history';
import { ANNOTATIONS_KEY, Page, type Block } from '../src/model/page';
import { EraseGesture, InkGesture, type PenHost } from '../src/app/penTools';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import { LassoTool } from '../src/app/lassoTool';

const stroke = (x: number, y: number, n = 2): Stroke => ({
  tool: 0,
  color: 0x1d1d1fff,
  width: 2,
  quantStep: 1 / 16,
  points: Array.from({ length: n }, (_, i) => ({ x: x + i * 3.3, y: y + i * 1.7, pressure: 0.5, t: i * 8 })),
});

function setup() {
  let t = 1000;
  const clock = () => (t += 1);
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, clock, () => `id${n++}`);
  const a = page.addCanvas({ x: 100, y: 100, w: 640, h: 420 })!;
  a.setStrokes([stroke(10, 10), stroke(200, 100), stroke(400.125, 300.5)]);
  page.annotations.setStrokes([stroke(-50, -50), stroke(900, 900)]);
  return { page, a, now: () => t };
}

/** What the invariant compares: content hash and bounds of a block / the annotation layer. */
const snapObj = (o: Block) => ({ hash: o.contentHash, bounds: { ...o.bounds }, deleted: o.deleted });
const snapAnn = (l: AnnotationLayer) => ({ hash: fnv1a64(l.encode()), bounds: l.bounds && { ...l.bounds } });

/** Applies `act` (returns the command), then checks undo → state before, redo → state after. */
function checkInvariant<S>(snap: () => S, act: () => Command | null): { before: S; after: S } {
  const h = new History();
  const before = snap();
  const cmd = act();
  expect(cmd).not.toBeNull();
  h.push(cmd!);
  const after = snap();
  expect(after).not.toEqual(before);
  h.undo();
  expect(snap()).toEqual(before);
  h.redo();
  expect(snap()).toEqual(after);
  h.undo();
  expect(snap()).toEqual(before);
  return { before, after };
}

describe('History: undo, redo, tail, depth', () => {
  const cmd = (log: string[], name: string): Command => ({ target: name, undo: () => log.push(`-${name}`), redo: () => log.push(`+${name}`) });

  it('undo/redo in order; nothing to do → null', () => {
    const log: string[] = [];
    const h = new History();
    expect(h.canUndo || h.canRedo).toBe(false);
    expect(h.undo()).toBeNull();
    h.push(cmd(log, 'a'));
    h.push(cmd(log, 'b'));
    h.undo();
    h.undo();
    expect(h.undo()).toBeNull();
    h.redo();
    expect(log).toEqual(['-b', '-a', '+a']);
    expect(h.sizes).toEqual({ undo: 1, redo: 1 });
  });

  it('a new action after undo drops the redo tail', () => {
    const log: string[] = [];
    const h = new History();
    h.push(cmd(log, 'a'));
    h.push(cmd(log, 'b'));
    h.undo();
    expect(h.canRedo).toBe(true);
    h.push(cmd(log, 'c'));
    expect(h.canRedo).toBe(false);
    expect(h.redo()).toBeNull();
    h.undo();
    h.undo();
    expect(log).toEqual(['-b', '-c', '-a']);
  });

  it(`depth ${HISTORY_DEPTH}: the oldest steps are dropped`, () => {
    expect(HISTORY_DEPTH).toBe(100);
    const log: string[] = [];
    const h = new History();
    for (let i = 0; i < 150; i++) h.push(cmd(log, String(i)));
    let undone = 0;
    while (h.undo()) undone++;
    expect(undone).toBe(100);
    expect(log[log.length - 1]).toBe('-50');
  });

  it('page and canvas scopes are separate', () => {
    const { page, a } = setup();
    const hs = new Histories();
    const created = createBlock(page, { x: 2000, y: 0, w: 640, h: 420 })!;
    hs.page.push(created.cmd);
    const before = a.strokes;
    a.addStroke(stroke(50, 50));
    hs.canvas(a.id).push(strokesEdit(a.id, a, before, a.strokes)!);
    hs.canvas(a.id).undo(); // canvas undo does not touch the page
    expect(a.strokes).toEqual(before);
    expect(created.obj.deleted).toBe(false);
    expect(hs.canvas('other').canUndo).toBe(false);
    hs.page.undo(); // page undo does not touch the canvas
    expect(created.obj.deleted).toBe(true);
    expect(hs.canvas(a.id).canRedo).toBe(true);
    hs.clear();
    expect(hs.page.canRedo || hs.canvas(a.id).canRedo).toBe(false);
  });
});

describe('invariant: undo → contentHash and bounds as before, redo → as after', () => {
  it('create block', () => {
    const { page } = setup();
    let obj: CanvasObject | null = null;
    // Before creation the block does not exist on the page; after undo it is a tombstone (not live).
    const live = () => page.live.map((o) => ({ id: o.id, ...snapObj(o) }));
    const { after } = checkInvariant(
      () => ({ live: live(), bounds: page.bounds }),
      () => {
        const c = createBlock(page, { x: 3000, y: 3000, w: 640, h: 420 })!;
        obj = c.obj;
        return c.cmd;
      },
    );
    expect(after.live).toHaveLength(2);
    expect(obj!.deleted).toBe(true);
  });

  it('move block', () => {
    const { a } = setup();
    const { before, after } = checkInvariant(() => snapObj(a), () => moveBlock(a, { x: 900, y: -50, w: 640, h: 420 }));
    expect(after.hash).toBe(before.hash); // moving does not touch the content
  });

  it('resize at the right/bottom edge', () => {
    const { a } = setup();
    checkInvariant(() => snapObj(a), () => resizeBlock(a, { x: 100, y: 100, w: 800, h: 300 }));
  });

  it('resize at the left/top edge (content shifted)', () => {
    const { a } = setup();
    const strokes = a.strokes;
    const { before, after } = checkInvariant(() => snapObj(a), () => resizeBlock(a, { x: 37.5, y: 170.25, w: 702.5, h: 349.75 }));
    expect(after.hash).not.toBe(before.hash);
    expect(a.strokes).toEqual(strokes); // exact float64 values back, not just the hash
  });

  it('delete block (undo clears deletedAt)', () => {
    const { page, a } = setup();
    const { before } = checkInvariant(() => ({ ...snapObj(a), live: page.live.length }), () => deleteBlock(page, a));
    expect(before.deleted).toBe(false);
    expect(a.deletedAt).toBeUndefined();
  });

  it('annotation stroke added / erased', () => {
    const { page } = setup();
    const l = page.annotations;
    checkInvariant(() => snapAnn(l), () => {
      const before = l.strokes;
      l.add(stroke(3000, 3000));
      return strokesEdit(ANNOTATIONS_KEY, l, before, l.strokes);
    });
    checkInvariant(() => snapAnn(l), () => {
      const before = l.strokes;
      l.setStrokes(before.slice(1));
      return strokesEdit(ANNOTATIONS_KEY, l, before, l.strokes);
    });
  });

  it('canvas stroke added / erased', () => {
    const { a } = setup();
    checkInvariant(() => snapObj(a), () => {
      const before = a.strokes;
      a.addStroke(stroke(5, 5));
      return strokesEdit(a.id, a, before, a.strokes);
    });
    checkInvariant(() => snapObj(a), () => {
      const before = a.strokes;
      a.setStrokes([before[0]!, before[2]!]);
      return strokesEdit(a.id, a, before, a.strokes);
    });
  });

  it('lasso move / delete', () => {
    const { a } = setup();
    checkInvariant(() => snapObj(a), () => {
      const before = a.strokes;
      a.setStrokes(moveSelected(before, new Set([before[1]!]), 12.5, -7).strokes);
      return strokesEdit(a.id, a, before, a.strokes);
    });
    checkInvariant(() => snapObj(a), () => {
      const before = a.strokes;
      a.setStrokes(deleteSelected(before, new Set([before[0]!, before[2]!])));
      return strokesEdit(a.id, a, before, a.strokes);
    });
  });

  it('undo and redo are ordinary edits: updatedAt changes', () => {
    const { page, a } = setup();
    const h = new History();
    h.push(moveBlock(a, { x: 0, y: 0, w: 640, h: 420 })!);
    const t1 = a.updatedAt;
    h.undo();
    expect(a.updatedAt).toBeGreaterThan(t1);
    h.push(deleteBlock(page, a));
    const t2 = a.updatedAt;
    h.undo();
    expect(a.updatedAt).toBeGreaterThan(t2);
    expect(page.toManifest().objects[0]!.deletedAt).toBeUndefined();
  });

  it('an unchanged edit is not recorded', () => {
    const { a } = setup();
    expect(moveBlock(a, { ...a.bounds })).toBeNull();
    expect(resizeBlock(a, { ...a.bounds })).toBeNull();
    expect(strokesEdit(a.id, a, a.strokes, a.strokes.slice())).toBeNull();
  });
});

describe('resize and the canvas history of the block', () => {
  /** Page position of every point of the block. */
  const onPage = (o: CanvasObject) => o.strokes.flatMap((s) => s.points.map((p) => [p.x + o.bounds.x, p.y + o.bounds.y]));

  it('canvas undo after a left/top resize keeps the drawing in place', () => {
    const { a } = setup();
    const hs = new Histories();
    const before = a.strokes;
    a.addStroke(stroke(600, 50));
    hs.canvas(a.id).push(strokesEdit(a.id, a, before, a.strokes)!);
    hs.page.push(resizeBlock(a, { x: 50, y: 60, w: 690, h: 460 }, () => hs.peekCanvas(a.id))!);
    const shifted = onPage(a);
    hs.canvas(a.id).undo(); // removes the added stroke…
    expect(a.strokes).toHaveLength(3);
    const rest = onPage(a);
    // …and the remaining strokes are where they were on the page (not 50/40 units off)
    rest.forEach(([x, y], i) => {
      expect(x).toBeCloseTo(shifted[i]![0]!, 9);
      expect(y).toBeCloseTo(shifted[i]![1]!, 9);
    });
    hs.page.undo(); // resize undone: back to the original stroke objects
    expect(a.strokes).toEqual(before);
    hs.canvas(a.id).redo();
    expect(a.strokes).toHaveLength(4);
    expect(a.strokes[3]!.points[0]).toMatchObject({ x: 600, y: 50 });
  });

  it('redo of a resize after a canvas edit keeps that edit', () => {
    const { a } = setup();
    const hs = new Histories();
    hs.page.push(resizeBlock(a, { x: 0, y: 100, w: 740, h: 420 }, () => hs.peekCanvas(a.id))!);
    hs.page.undo();
    const before = a.strokes;
    a.addStroke(stroke(500, 400));
    hs.canvas(a.id).push(strokesEdit(a.id, a, before, a.strokes)!);
    hs.page.redo();
    expect(a.strokes).toHaveLength(4);
    expect(a.strokes[3]!.points[0]).toMatchObject({ x: 600, y: 400 }); // shifted by +100 with the rest
    hs.canvas(a.id).undo();
    expect(a.strokes).toHaveLength(3);
    expect(a.strokes[0]!.points[0]).toMatchObject({ x: 110, y: 10 });
  });
});

// ---- gestures: one touch = one step ----

const pt = (x: number, y: number): InputPoint => ({ x, y, pressure: 0.5, t: 0, pointerType: 'pen' });

function fakeHost(page: Page, log: { cmd: Command; scope?: Block }[]): SelectHost {
  const host: PenHost = {
    page,
    pageCam: { x: 0, y: 0, scale: 1 },
    ceilingText: '',
    record: (cmd, scope) => void (cmd && log.push({ cmd, scope })),
    changed: () => {},
    drawFinished: () => {},
    redrawMain: () => {},
    toast: () => {},
  };
  return { ...host, canvasHistory: () => undefined, resized: () => {}, enterFocus: () => {}, deleted: () => {} };
}

describe('gestures record one history step per touch', () => {
  const fakeEl = () => ({ appendChild() {}, classList: { toggle() {} }, style: {}, offsetWidth: 0, offsetHeight: 0 }) as unknown as HTMLElement;
  beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, setAttribute() {}, textContent: '' }) }));
  afterEach(() => vi.unstubAllGlobals());

  it('an eraser touch that erases several strokes is one step', () => {
    const { page } = setup();
    const log: { cmd: Command }[] = [];
    const host = fakeHost(page, log);
    const before = page.annotations.strokes;
    const g = new EraseGesture(host, 'annotations', host.pageCam, [pt(-50, -50)]);
    for (let x = -50; x <= 950; x += 20) g.move([pt(x, x)]);
    g.up();
    expect(page.annotations.strokes).toHaveLength(0);
    expect(log).toHaveLength(1);
    log[0]!.cmd.undo();
    expect(page.annotations.strokes).toEqual(before);
  });

  it('a pen stroke in a canvas is one step of that canvas', () => {
    const { page, a } = setup();
    const log: { cmd: Command; scope?: Block }[] = [];
    const host = fakeHost(page, log);
    const g = new InkGesture(host, a, { x: 100, y: 100, scale: 1 }, { color: 0x000000ff, widthPx: 2 }, [pt(150, 150)]);
    for (let i = 1; i < 20; i++) g.move([pt(150 + i, 150 + i)], []);
    g.up();
    expect(log).toHaveLength(1);
    expect(log[0]!.scope).toBe(a);
    expect(a.strokes).toHaveLength(4);
  });

  it('moving a block with "Выбор" is one step, applied at pen up', () => {
    const { page, a } = setup();
    const log: { cmd: Command }[] = [];
    const tool = new SelectTool(fakeHost(page, log), fakeEl());
    const g = tool.down(pt(300, 300)); // inside block a → selects it
    expect(tool.selected).toBe(a);
    for (let i = 1; i <= 30; i++) g.move([pt(300 + i * 10, 300 + i * 5)], []);
    expect(a.bounds).toEqual({ x: 100, y: 100, w: 640, h: 420 }); // not changed while dragging
    expect(tool.override?.rect).toEqual({ x: 400, y: 250, w: 640, h: 420 });
    g.up();
    expect(log).toHaveLength(1);
    expect(a.bounds).toEqual({ x: 400, y: 250, w: 640, h: 420 });
    log[0]!.cmd.undo();
    expect(a.bounds).toEqual({ x: 100, y: 100, w: 640, h: 420 });
  });

  it('a tap selects without moving; a tap on empty space deselects', () => {
    const { page, a } = setup();
    const log: { cmd: Command }[] = [];
    const tool = new SelectTool(fakeHost(page, log), fakeEl());
    const g = tool.down(pt(300, 300));
    g.move([pt(301, 301)], []); // within the slop
    g.up();
    expect(tool.selected).toBe(a);
    expect(log).toHaveLength(0);
    tool.down(pt(5000, 5000)).up();
    expect(tool.selected).toBeNull();
  });

  it('resizing by a handle is one step; minimum size holds', () => {
    const { page, a } = setup();
    const log: { cmd: Command }[] = [];
    const tool = new SelectTool(fakeHost(page, log), fakeEl());
    tool.down(pt(300, 300)).up(); // select
    const g = tool.down(pt(100 + 640 + 10, 100 + 420 + 10)); // near the se corner (within 22 px)
    for (let i = 1; i <= 10; i++) g.move([pt(750 - i * 100, 530 - i * 100)], []);
    g.up();
    expect(log).toHaveLength(1);
    expect(a.bounds).toEqual({ x: 100, y: 100, w: 160, h: 120 });
  });

  it('lasso: select by drawing, move as one step, delete', () => {
    const { page, a } = setup();
    const log: { cmd: Command; scope?: Block }[] = [];
    const tool = new LassoTool(fakeHost(page, log), fakeEl());
    const cam = { x: 100, y: 100, scale: 1 }; // local → screen
    const s0 = a.strokes;
    // Lasso around the stroke at local (200, 100) only.
    const g = tool.down(pt(280, 180), a, cam);
    for (const [x, y] of [[340, 180], [340, 230], [280, 230]] as const) g.move([pt(x, y)], []);
    g.up();
    expect(tool.active).toBe(true);
    const m = tool.down(pt(305, 205), a, cam); // inside the selection rectangle → move
    for (let i = 1; i <= 10; i++) m.move([pt(305 + i * 5, 205)], []);
    m.up();
    expect(log).toHaveLength(1);
    expect(log[0]!.scope).toBe(a);
    expect(a.strokes[1]!.points[0]).toMatchObject({ x: 250, y: 100 });
    expect(a.strokes[1]!.quantStep).toBe(s0[1]!.quantStep);
    expect(a.strokes[0]).toBe(s0[0]);
    log[0]!.cmd.undo();
    expect(a.strokes).toEqual(s0);
  });
});
