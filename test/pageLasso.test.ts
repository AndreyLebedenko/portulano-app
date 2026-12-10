// Step 10.4 (Р-10.2): the lasso of the page (annotation strokes only), its steps in the history of the page and the
// ceiling, "В новый canvas", copy / cut / duplicate / paste of annotation strokes, the shrink of a paste into a
// canvas that does not fit what is visible, "Выделить всё" (the buttons of the panels and Cmd/Ctrl + A), a command
// in the middle of a drag, and the keys while a dialog is open.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardController, type ClipboardHost, type KeyLike } from '../src/app/clipboardController';
import { ClipboardStore } from '../src/app/clipboardStore';
import { LassoTool } from '../src/app/lassoTool';
import { EraseGesture, InkGesture, gestureAfterCommand, type PenGesture, type PenHost } from '../src/app/penTools';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import { selectAllKey, shortcutKey, type ShortcutHost } from '../src/app/shortcuts';
import { Toolbars, initialTools } from '../src/app/toolbars';
import { encodeInk } from '../src/ink/codec';
import { strokesBBox } from '../src/ink/lasso';
import { scaleStroke, type Stroke } from '../src/ink/stroke';
import type { InputPoint } from '../src/input/types';
import { ANNOTATIONS_KEY, AnnotationLayer } from '../src/model/annotations';
import { STROKE_KIND } from '../src/model/canvasItems';
import type { CanvasObject } from '../src/model/canvasObject';
import { fitScale } from '../src/model/clipboard';
import { INK_CANVAS_PAD, canvasRectAround } from '../src/model/edits';
import { History, type Command } from '../src/model/history';
import { Page, type Block } from '../src/model/page';
import { MIN_BLOCK_H, MIN_BLOCK_W } from '../src/model/placement';
import { toScreen, type Camera, type Rect, type Vec } from '../src/view/camera';
import { LASSO_PAD_PX } from '../src/view/lassoFrame';
import { localArea } from '../src/view/layout';
import { memoryMeta } from './helpers/fakeShow';

beforeEach(() => vi.stubGlobal('document', { createElement: () => ({ addEventListener() {}, textContent: '' }) }));
afterEach(() => vi.unstubAllGlobals());

/** A stroke 30 × 12 from (x, y), 2 wide; the coordinates are multiples of the step. */
function ink(x: number, y: number, o: { w?: number; h?: number; width?: number; color?: number } = {}): Stroke {
  const w = o.w ?? 30;
  const h = o.h ?? 12;
  return {
    tool: 0,
    color: o.color ?? 0xd62d2dff,
    width: o.width ?? 2,
    quantStep: 1 / 16,
    points: [0, 1, 2].map((i) => ({ x: x + (w / 2) * i, y: y + (h / 2) * i, pressure: (60 + i * 40) / 255, tiltX: 5 + i, tiltY: -5 - i, t: i * 8 })),
  };
}

const pt = (x: number, y: number): InputPoint => ({ x, y, pressure: 0.5, t: 0, pointerType: 'pen' });
const bbox = (s: readonly Stroke[]) => strokesBBox(s)!;
const size = (s: readonly Stroke[]) => ({ w: bbox(s).maxX - bbox(s).minX, h: bbox(s).maxY - bbox(s).minY });
const centre = (s: readonly Stroke[]): Vec => ({ x: (bbox(s).minX + bbox(s).maxX) / 2, y: (bbox(s).minY + bbox(s).maxY) / 2 });

const WORK: Rect = { x: 0, y: 64, w: 1000, h: 600 };

/** A page with a canvas that has a stroke of its own, annotations on top of it and beside it; the app's side as in app.ts. */
function rig() {
  let t = 1000;
  let n = 0;
  const page = new Page({ pageId: 'p1', projectId: 'pr', title: 't' }, () => (t += 1), () => `id${n++}`);
  const block = page.addCanvas({ x: 0, y: 0, w: 640, h: 420 })!;
  const inner = ink(100, 100); // the content of the block: at page (100, 100), under the annotations below
  block.setStrokes([inner]);
  const A = ink(100, 100);
  const B = ink(200, 150, { color: 0x2f7df6ff, width: 4 });
  const C = ink(800, 500); // outside the lasso of the tests
  page.annotations.setStrokes([A, B, C]);

  const pageHistory = new History();
  const histories = new Map<string, History>();
  const hist = (id: string) => histories.get(id) ?? (histories.set(id, new History()), histories.get(id)!);
  const toasts: string[] = [];
  const changed: string[] = [];
  const state = {
    focus: null as CanvasObject | null,
    pageCam: { x: 0, y: 0, scale: 1 } as Camera,
    innerCam: { x: 0, y: 64, scale: 1 } as Camera,
    selected: null as Block | null,
    /** The gesture of the pen, as the app holds it. */
    pen: null as PenGesture | null,
    penFinished: 0,
  };
  const record = (cmd: Command | null, scope?: Block) => {
    if (cmd) (scope ? hist(scope.id) : pageHistory).push(cmd);
  };
  const penHost: PenHost = {
    page,
    get pageCam() {
      return state.pageCam;
    },
    record,
    changed: (id) => void changed.push(id),
    drawFinished: () => {},
    redrawMain: () => {},
    toast: (m) => void toasts.push(m),
    ceilingText: 'C',
  };
  const lasso = new LassoTool(penHost, { appendChild() {} } as unknown as HTMLElement, undefined, () => WORK);
  const cam = () => (state.focus ? state.innerCam : state.pageCam);
  const deletedBlocks: Block[] = [];
  const host: ClipboardHost = {
    page: () => page,
    focusKind: () => (state.focus ? 'canvas' : 'page'),
    selected: () => state.selected,
    view: () => localArea(state.pageCam, WORK),
    deleteSelected: () => void deletedBlocks.push(state.selected!),
    record,
    showPasted: () => {},
    finishPen: () => {
      // as the app does it
      state.penFinished++;
      state.pen = gestureAfterCommand(state.pen);
    },
    canvas: () => state.focus,
    itemSelection: () => {
      const s = lasso.selection;
      return s && s.obj === (state.focus ?? page.annotations) ? { obj: s.obj, groups: [{ kind: STROKE_KIND, items: s.strokes }] } : null;
    },
    sheetView: () => ({ view: localArea(cam(), WORK), scale: cam().scale }),
    deleteItems: () => lasso.deleteSelected(),
    showPastedItems: (sheet, groups) => lasso.select(sheet, groups.flatMap((g) => g.items as Stroke[])),
    text: () => null,
    settleText: () => {},
    deleteWord: () => {},
    showPastedWords: () => {},
    isTypingField: () => false,
    toast: (m) => void toasts.push(m),
    refresh: () => {},
    ceilingText: 'C',
  };
  const kv = new Map<string, unknown>();
  const ctl = new ClipboardController(host, new ClipboardStore(async () => memoryMeta(kv)), {
    system: null,
    now: () => t,
    picture: vi.fn(async () => ({ blob: new Blob(), width: 1, height: 1 })),
  });
  const ann = () => page.annotations.strokes;
  const picked = () => lasso.selection?.strokes ?? [];
  /** The lasso is drawn around the screen rectangle. */
  const around = (x0: number, y0: number, x1: number, y1: number) => {
    const g = lasso.down(pt(x0, y0), page.annotations, state.pageCam);
    g.move([pt(x1, y0), pt(x1, y1), pt(x0, y1)], []);
    g.up();
  };
  const drag = (from: Vec, to: Vec) => {
    const g = lasso.down(pt(from.x, from.y), page.annotations, state.pageCam);
    for (let i = 1; i <= 4; i++) g.move([pt(from.x + ((to.x - from.x) * i) / 4, from.y + ((to.y - from.y) * i) / 4)], []);
    g.up();
  };
  const frameCentre = () => toScreen(state.pageCam, centre(picked()));
  /** The pen goes down on the screen at `from`, drags by (dx, dy) and stays down. */
  const hold = (from: Vec, dx: number, dy: number, sheet: AnnotationLayer | CanvasObject = page.annotations) => {
    const g = lasso.down(pt(from.x, from.y), sheet, cam());
    g.move([pt(from.x + dx, from.y + dy)], []);
    state.pen = g;
    return {
      /** The pen goes on and is lifted (the app would not even hand these to a finished gesture). */
      release: () => {
        g.move([pt(from.x + dx + 70, from.y + dy + 70)], []);
        g.up();
      },
    };
  };
  return { page, penHost, block, inner, A, B, C, pageHistory, hist, toasts, changed, state, lasso, ctl, host, ann, picked, around, drag, hold, frameCentre, deletedBlocks };
}

describe('the lasso of the page selects annotation strokes only', () => {
  it('around a block with its own stroke and annotations over it: only the annotations', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    expect(r.picked()).toEqual([r.A, r.B]);
    expect(r.lasso.selection!.obj).toBe(r.page.annotations);
    expect(r.picked()).not.toContain(r.inner);
    expect(r.block.strokes).toEqual([r.inner]);
  });

  it('a drag moves them: one step of the history of the page, the block is untouched, undo is exact', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const c = r.frameCentre();
    r.drag(c, { x: c.x + 50, y: c.y + 20 });
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.hist(r.block.id).sizes.undo).toBe(0);
    expect(r.ann()[0]!.points[0]).toMatchObject({ x: 150, y: 120 });
    expect(r.ann()[1]!.points[0]).toMatchObject({ x: 250, y: 170 });
    expect(r.ann()[2]).toBe(r.C);
    expect(r.block.strokes).toEqual([r.inner]);
    expect(r.changed).toContain(ANNOTATIONS_KEY);
    const moved = r.ann().slice();
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.lasso.selection).toBeNull(); // the selected (moved) strokes are not there: nothing left to act on
    r.pageHistory.redo();
    expect(r.ann()).toEqual(moved);
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
  });

  it('a resize by a corner handle is one step of the page; undo and redo are exact', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const b = bbox(r.picked());
    const se = { x: b.maxX + LASSO_PAD_PX / 2, y: b.maxY + LASSO_PAD_PX / 2 };
    r.drag(se, { x: se.x + b.maxX - b.minX, y: se.y + b.maxY - b.minY }); // twice the size
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.picked().map((s) => s.width)).toEqual([4, 8]);
    const resized = r.ann().slice();
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.lasso.selection).toBeNull();
    r.pageHistory.redo();
    expect(r.ann()).toEqual(resized);
  });

  it('"Удалить" is one step of the page', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.lasso.deleteSelected();
    expect(r.ann()).toEqual([r.C]);
    expect(r.pageHistory.sizes.undo).toBe(1);
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.lasso.selection).toBeNull();
    r.pageHistory.redo();
    expect(r.ann()).toEqual([r.C]);
  });
});

describe('the ceiling of the page', () => {
  it('a move past it is taken back with a toast: no step, the strokes and the selection as they were', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const c = r.frameCentre();
    r.drag(c, { x: c.x + 40_000, y: c.y });
    expect(r.toasts).toEqual(['Так нельзя: страница не больше C']);
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.ann()[0]).toBe(r.A);
    expect(r.picked()).toEqual([r.A, r.B]);
    expect(r.pageHistory.sizes).toEqual({ undo: 0, redo: 0 });
  });

  it('a resize past it is taken back too', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const b = bbox(r.picked());
    const se = { x: b.maxX + LASSO_PAD_PX / 2, y: b.maxY + LASSO_PAD_PX / 2 };
    r.drag(se, { x: se.x + 40_000, y: se.y });
    expect(r.toasts).toEqual(['Так нельзя: страница не больше C']);
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.picked()).toEqual([r.A, r.B]);
    expect(r.pageHistory.sizes.undo).toBe(0);
  });

  it('the places the selection leaves do not count: everything on the page may move far away together', () => {
    const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' });
    page.annotations.setStrokes([ink(0, 0)]);
    expect(page.canAnnotate([ink(100_000, 100_000)])).toBe(true);
    expect(page.canAnnotate([ink(0, 0), ink(30_000, 0)])).toBe(false);
    page.addCanvas({ x: 0, y: 0, w: 200, h: 200 });
    expect(page.canAnnotate([ink(30_000, 0)])).toBe(false); // the block stays
    expect(page.canAnnotate([])).toBe(true);
  });

  it('a paste and a duplicate that would pass it are refused: nothing changes', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    r.state.pageCam = { x: -60_000, y: 0, scale: 1 }; // the visible area is far to the right
    r.ctl.paste();
    expect(r.toasts).toEqual(['Здесь нельзя: страница не больше C']);
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.pageHistory.sizes.undo).toBe(0);
    r.ctl.duplicate(); // the original is out of sight: the copy would go to the centre too
    expect(r.toasts).toEqual(['Здесь нельзя: страница не больше C', 'Здесь нельзя: страница не больше C']);
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.picked()).toEqual([r.A, r.B]);
    expect(r.pageHistory.sizes.undo).toBe(0);
  });
});

describe('"В новый canvas"', () => {
  it('one step: a canvas around the selected strokes, they keep their places, look and order; undo and redo are exact', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const before = r.ann();
    const live = r.page.live.length;
    const obj = r.lasso.toNewCanvas()!;
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.page.live).toHaveLength(live + 1);
    expect(r.page.live[r.page.live.length - 1]).toBe(obj);
    expect(r.ann()).toEqual([r.C]);
    expect(r.lasso.active).toBe(false); // the selection is dropped, not just emptied of strokes that left
    expect(obj.strokes).toHaveLength(2);
    [r.A, r.B].forEach((s, i) => {
      const moved = obj.strokes[i]!;
      expect(moved).toMatchObject({ tool: s.tool, color: s.color, width: s.width, quantStep: s.quantStep });
      // local coordinates are page units from the origin of the block: the same place on the screen
      expect(moved.points.map((p) => ({ ...p, x: p.x + obj.bounds.x, y: p.y + obj.bounds.y }))).toEqual(s.points);
    });
    // the margin: the frame of the strokes (half the width included), INK_CANVAS_PAD around, whole units
    const f = bbox([r.A, r.B]);
    expect(obj.bounds).toEqual({
      x: Math.floor(f.minX - INK_CANVAS_PAD),
      y: 72, // the strokes are 99…164 with their widths; the margins make 113, less than the smallest height: centred in it
      w: Math.ceil(f.maxX + INK_CANVAS_PAD) - Math.floor(f.minX - INK_CANVAS_PAD),
      h: MIN_BLOCK_H,
    });
    const after = obj.strokes;

    r.pageHistory.undo();
    expect(r.ann()).toHaveLength(before.length);
    before.forEach((s, i) => expect(r.ann()[i]).toBe(s)); // the very same strokes in the same order
    expect(r.page.live).toHaveLength(live);
    expect(obj.deleted).toBe(true);
    r.pageHistory.redo();
    expect(r.ann()).toEqual([r.C]);
    expect(obj.deleted).toBe(false);
    expect(obj.strokes).toBe(after);
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
    expect(r.hist(obj.id).sizes.undo).toBe(0);
  });

  it('the command saves both the block and the annotations', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const obj = r.lasso.toNewCanvas()!;
    expect(r.pageHistory.undo()!.targets).toEqual([obj.id, ANNOTATIONS_KEY]);
  });

  it('a tiny drawing is centred in the smallest block', () => {
    const dot = ink(500, 500, { w: 2, h: 2 });
    const rect = canvasRectAround([dot]);
    expect(rect).toMatchObject({ w: MIN_BLOCK_W, h: MIN_BLOCK_H });
    expect(Math.abs(rect.x + rect.w / 2 - 501)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.y + rect.h / 2 - 501)).toBeLessThanOrEqual(1);
  });

  it('at the ceiling of the page: a toast, nothing changes', () => {
    const r = rig();
    // strokes right at the ceiling: the margin of the block would pass it
    const edge = ink(20_480 - 33, 100);
    r.page.annotations.setStrokes([edge]);
    expect(r.page.canAnnotate([edge])).toBe(true);
    r.lasso.select(r.page.annotations, [edge]);
    const live = r.page.live.length;
    expect(r.lasso.toNewCanvas()).toBeNull();
    expect(r.toasts).toEqual(['Здесь нельзя: страница не больше C']);
    expect(r.page.live).toHaveLength(live);
    expect(r.page.objects).toHaveLength(live);
    expect(r.ann()).toEqual([edge]);
    expect(r.picked()).toEqual([edge]);
    expect(r.pageHistory.sizes.undo).toBe(0);
  });

  it('the new block selected with "Выбор" is not selected any more after undo, and is back after redo', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    const obj = r.lasso.toNewCanvas()!;
    const selectHost: SelectHost = Object.assign(Object.create(r.penHost) as PenHost, {
      canvasHistory: () => undefined,
      resized: () => {},
      enterFocus: () => {},
      deleted: () => {},
    });
    const select = new SelectTool(selectHost, { appendChild() {} } as unknown as HTMLElement);
    select.select(obj);
    r.pageHistory.undo();
    select.validate(); // what the app does after every edit
    expect(select.selected).toBeNull();
    expect(r.lasso.selection).toBeNull();
    expect(r.page.live).not.toContain(obj);
    r.pageHistory.redo();
    expect(r.page.live).toContain(obj);
    expect(obj.strokes).toHaveLength(2);
  });

  it('it does nothing for the strokes of a canvas', () => {
    const r = rig();
    r.lasso.select(r.block, [r.inner]);
    expect(r.lasso.toNewCanvas()).toBeNull();
    expect(r.pageHistory.sizes.undo).toBe(0);
  });
});

describe('the clipboard on the page', () => {
  it('copy: the record of canvas items, as from a canvas; cut is one step', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    expect(r.ctl.copy()).toBe(true);
    expect(r.ctl.entry).toMatchObject({ kind: 'canvas-items', source: { pageId: 'p1', ids: [ANNOTATIONS_KEY] } });
    expect(r.ctl.canPaste).toBe(true);
    r.ctl.cut();
    expect(r.ann()).toEqual([r.C]);
    expect(r.pageHistory.sizes.undo).toBe(1);
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
  });

  it('paste: into the annotations, in the centre of the visible area, at the size they have, selected; repeated pastes cascade', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    r.state.pageCam = { x: 0, y: 0, scale: 4 }; // zoomed in: what is visible is smaller than the strokes in page units
    r.ctl.paste();
    expect(r.ann()).toHaveLength(5);
    expect(r.pageHistory.sizes.undo).toBe(1);
    expect(r.block.strokes).toEqual([r.inner]);
    const first = r.picked();
    expect(first).toHaveLength(2);
    expect(first.every((s) => r.ann().includes(s))).toBe(true);
    const view = localArea(r.state.pageCam, WORK);
    expect(centre(first).x).toBeCloseTo(view.x + view.w / 2, 9);
    expect(centre(first).y).toBeCloseTo(view.y + view.h / 2, 9);
    expect(size(first)).toEqual(size([r.A, r.B]));
    expect(first.map((s) => s.width)).toEqual([2, 4]);
    r.ctl.paste();
    expect(r.picked()[0]!.points[0]!.x - first[0]!.points[0]!.x).toBeCloseTo(24 / 4, 9);
    const both = r.ann().slice();
    r.pageHistory.undo();
    expect(r.lasso.selection).toBeNull(); // the pasted strokes are gone
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    r.pageHistory.redo();
    r.pageHistory.redo();
    expect(r.ann()).toEqual(both);
  });

  it('onto the page nothing is shrunk, also when it is larger than what is visible', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    r.state.pageCam = { x: 0, y: 0, scale: 20 }; // 50 × 30 page units are visible, the strokes are about 133 × 65
    const view = localArea(r.state.pageCam, WORK);
    expect(size([r.A, r.B]).w).toBeGreaterThan(view.w);
    expect(size([r.A, r.B]).h).toBeGreaterThan(view.h);
    r.ctl.paste();
    expect(size(r.picked())).toEqual(size([r.A, r.B]));
    expect(r.picked().map((s) => [s.width, s.quantStep])).toEqual([[2, 1 / 16], [4, 1 / 16]]);
  });

  it('strokes copied in a canvas paste onto the page', () => {
    const r = rig();
    r.state.focus = r.block;
    r.lasso.select(r.block, [r.inner]);
    r.ctl.copy();
    r.state.focus = null;
    r.lasso.clear();
    r.ctl.paste();
    expect(r.ann()).toHaveLength(4);
    expect(r.pageHistory.sizes.undo).toBe(1);
    expect(r.hist(r.block.id).sizes.undo).toBe(0);
    const after = r.ann().slice();
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.lasso.selection).toBeNull();
    r.pageHistory.redo();
    expect(r.ann()).toEqual(after);
  });

  it('duplicate: next to the original when it is in sight, else in the centre; one step', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.duplicate();
    expect(r.pageHistory.sizes.undo).toBe(1);
    expect(r.picked()[0]!.points[0]).toMatchObject({ x: 124, y: 124 });
    const after = r.ann().slice();
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.lasso.selection).toBeNull();
    r.pageHistory.redo();
    expect(r.ann()).toEqual(after);
    r.lasso.select(r.page.annotations, [r.A]);
    r.state.pageCam = { x: -3000, y: 0, scale: 1 };
    r.ctl.duplicate();
    expect(centre(r.picked()).x).toBeCloseTo(3500, 9);
    expect(centre(r.picked()).y).toBeCloseTo(364, 9); // the work area is 64…664
  });

  it('read-only annotations refuse a paste', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    r.lasso.clear();
    r.page.annotations = new AnnotationLayer([], 'bad', new Uint8Array([1]));
    r.ctl.paste();
    expect(r.toasts).toEqual(['Аннотации не прочитались и открыты только для просмотра']);
    expect(r.pageHistory.sizes.undo).toBe(0);
  });

  const key = (k: string): KeyLike => ({ key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {} });

  it('Cmd + C, X, V, D work on the lasso selection of the page, else on the selected block', () => {
    const r = rig();
    r.state.selected = r.block;
    expect(r.ctl.key(key('c'))).toBe(true);
    expect(r.ctl.entry?.kind).toBe('blocks');
    r.state.selected = null;
    r.around(50, 50, 400, 300);
    expect(r.ctl.key(key('c'))).toBe(true);
    expect(r.ctl.entry?.kind).toBe('canvas-items');
    expect(r.ctl.key(key('x'))).toBe(true);
    expect(r.ann()).toEqual([r.C]);
    expect(r.deletedBlocks).toEqual([]);
    expect(r.ctl.key(key('v'))).toBe(true);
    expect(r.ann()).toHaveLength(3);
    expect(r.ctl.key(key('d'))).toBe(true);
    expect(r.ann()).toHaveLength(5);
    r.lasso.clear();
    expect(r.ctl.key(key('d'))).toBe(false); // nothing is selected
  });

  it('a selection of a canvas is not a selection of the page', () => {
    const r = rig();
    r.lasso.select(r.block, [r.inner]);
    expect(r.ctl.copy()).toBe(false);
    expect(r.ctl.entry).toBeNull();
  });
});

describe('a paste into a canvas that does not fit what is visible is shrunk', () => {
  /** Strokes 400 × 200 (the points), 6 wide, copied in the canvas at ×1; then pasted with the camera at `depth`. */
  function copied(depth: number) {
    const r = rig();
    const big = [ink(0, 0, { w: 400, h: 200, width: 6 }), ink(100, 50, { w: 100, h: 50, width: 2 })];
    r.block.setStrokes(big);
    r.state.focus = r.block;
    r.lasso.select(r.block, big);
    r.ctl.copy();
    const other = r.page.addCanvas({ x: 900, y: 0, w: 640, h: 420 })!;
    r.state.focus = other;
    r.state.innerCam = { x: 0, y: 64, scale: depth };
    return { ...r, big, other, view: localArea(r.state.innerCam, WORK) };
  }

  it('fits: the size, widths and step are unchanged', () => {
    const r = copied(1);
    r.ctl.paste();
    const pasted = r.other.strokes;
    expect(size(pasted)).toEqual(size(r.big));
    expect(pasted.map((s) => [s.width, s.quantStep])).toEqual(r.big.map((s) => [s.width, s.quantStep]));
  });

  it('a larger view never enlarges', () => {
    const r = copied(0.25);
    r.ctl.paste();
    expect(size(r.other.strokes)).toEqual(size(r.big));
  });

  it('does not fit: the same factor on both axes, widths and step by the rules of the lasso resize, centred', () => {
    const r = copied(10); // the view is 100 × 60 local units
    const from = size(r.big); // 406 × 206
    const k = Math.min(r.view.w / from.w, r.view.h / from.h);
    expect(k).toBeLessThan(1);
    r.ctl.paste();
    const pasted = r.other.strokes;
    expect(size(pasted).w).toBeCloseTo(from.w * k, 4);
    expect(size(pasted).h).toBeCloseTo(from.h * k, 4);
    expect(size(pasted).w).toBeLessThanOrEqual(r.view.w + 1e-4);
    expect(size(pasted).h).toBeLessThanOrEqual(r.view.h + 1e-4);
    expect(centre(pasted).x).toBeCloseTo(r.view.x + r.view.w / 2, 4);
    expect(centre(pasted).y).toBeCloseTo(r.view.y + r.view.h / 2, 4);
    pasted.forEach((s, i) => {
      const same = scaleStroke(r.big[i]!, 0, 0, k, k);
      expect(s.width).toBe(same.width);
      expect(s.quantStep).toBe(same.quantStep);
      expect(s.quantStep).toBeLessThan(r.big[i]!.quantStep);
    });
    expect(() => encodeInk(pasted)).not.toThrow();
    expect(r.hist(r.other.id).sizes.undo).toBe(1);
    const kept = r.other.strokes;
    r.hist(r.other.id).undo();
    expect(r.other.strokes).toEqual([]);
    expect(r.lasso.selection).toBeNull();
    r.hist(r.other.id).redo();
    expect(r.other.strokes).toEqual(kept);
  });

  it('a repeated paste of shrunk strokes cascades', () => {
    const r = copied(10);
    r.ctl.paste();
    const first = r.picked()[0]!.points[0]!;
    r.ctl.paste();
    const second = r.picked()[0]!.points[0]!;
    expect(second.x - first.x).toBeCloseTo(2.4, 6);
    expect(second.y - first.y).toBeCloseTo(2.4, 6);
    expect(r.other.strokes).toHaveLength(4);
  });

  it('"Дублировать" keeps the size', () => {
    const r = copied(1);
    r.state.focus = r.block;
    r.state.innerCam = { x: 0, y: 64, scale: 10 };
    r.lasso.select(r.block, r.big);
    r.ctl.duplicate();
    expect(size(r.picked()).w).toBeCloseTo(size(r.big).w, 9);
    expect(r.picked().map((s) => s.width)).toEqual([6, 2]);
  });

  it('the factor', () => {
    expect(fitScale({ w: 10, h: 10 }, { w: 100, h: 100 })).toBe(1);
    expect(fitScale({ w: 200, h: 10 }, { w: 100, h: 100 })).toBe(0.5);
    expect(fitScale({ w: 10, h: 400 }, { w: 100, h: 100 })).toBe(0.25);
    expect(fitScale({ w: 10, h: 10 }, { w: 100, h: 0 })).toBe(1);
  });
});

describe('"Выделить всё": Cmd/Ctrl + A', () => {
  function press(o: Partial<KeyLike> = {}, lassoOn = true) {
    let selected = 0;
    let prevented = 0;
    const e: KeyLike = { key: 'a', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: () => void prevented++, ...o };
    const taken = selectAllKey(e, { lassoOn: () => lassoOn, selectAll: () => void selected++ });
    return { taken, selected, prevented };
  }

  it('with the lasso on: Cmd or Ctrl + A selects all and stops the browser', () => {
    expect(press()).toEqual({ taken: true, selected: 1, prevented: 1 });
    expect(press({ metaKey: false, ctrlKey: true })).toEqual({ taken: true, selected: 1, prevented: 1 });
    expect(press({ key: 'A' }).selected).toBe(1);
    expect(press({ repeat: true })).toEqual({ taken: true, selected: 0, prevented: 1 });
  });

  it('left alone: without the lasso (text focus too), in a field, with other keys', () => {
    const no = { taken: false, selected: 0, prevented: 0 };
    expect(press({}, false)).toEqual(no);
    expect(press({ target: { tagName: 'INPUT' } as unknown as EventTarget })).toEqual(no);
    expect(press({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget })).toEqual(no);
    expect(press({ metaKey: false })).toEqual(no);
    expect(press({ shiftKey: true })).toEqual(no);
    expect(press({ altKey: true })).toEqual(no);
    expect(press({ isComposing: true })).toEqual(no);
    expect(press({ key: 'c' })).toEqual(no);
  });
});

describe('a command in the middle of a drag: the drag ends first, as its own step', () => {
  const key = (k: string): KeyLike => ({ key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {} });

  /** A, B selected, the clipboard holds them; the pen holds the selection dragged by (50, 20). */
  function dragging() {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    const pen = r.hold(r.frameCentre(), 50, 20);
    const moved = r.ann().slice();
    expect(moved[0]!.points[0]).toMatchObject({ x: 150, y: 120 });
    return { ...r, pen, moved };
  }

  /** The steps from the start: the drag, then the command; both come back exactly. */
  function twoSteps(r: ReturnType<typeof dragging>, history = r.pageHistory, strokes = r.ann) {
    const after = strokes().slice();
    expect(history.sizes).toEqual({ undo: 2, redo: 0 });
    history.undo();
    expect(strokes()).toEqual(r.moved);
    history.undo();
    expect(strokes()).toEqual([r.A, r.B, r.C]);
    history.redo();
    history.redo();
    expect(strokes()).toEqual(after);
  }

  it('Cmd + V: the dragged strokes and the pasted ones are both there, and stay after the pen goes on', () => {
    const r = dragging();
    expect(r.ctl.key(key('v'))).toBe(true);
    r.pen.release();
    expect(r.ann()).toHaveLength(5);
    expect(r.ann().slice(0, 3)).toEqual(r.moved);
    expect(r.picked()).toHaveLength(2);
    twoSteps(r);
  });

  it('the "Вставить" button during a resize', () => {
    const r = rig();
    r.around(50, 50, 400, 300);
    r.ctl.copy();
    const b = bbox(r.picked());
    const pen = r.hold({ x: b.maxX + LASSO_PAD_PX / 2, y: b.maxY + LASSO_PAD_PX / 2 }, 60, 30);
    const resized = r.ann().slice();
    expect(resized[0]!.width).toBeGreaterThan(2);
    r.ctl.paste();
    pen.release();
    expect(r.ann()).toHaveLength(5);
    expect(r.ann().slice(0, 3)).toEqual(resized);
    expect(r.pageHistory.sizes).toEqual({ undo: 2, redo: 0 });
    const after = r.ann().slice();
    r.pageHistory.undo();
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    r.pageHistory.redo();
    r.pageHistory.redo();
    expect(r.ann()).toEqual(after);
  });

  it('Cmd + X cuts what was dragged; Cmd + D duplicates it; Cmd + C copies it where it is now', () => {
    const cut = dragging();
    cut.ctl.key(key('x'));
    cut.pen.release();
    expect(cut.ann()).toEqual([cut.C]);
    twoSteps(cut);

    const dup = dragging();
    dup.ctl.key(key('d'));
    dup.pen.release();
    expect(dup.ann()).toHaveLength(5);
    expect(dup.picked()[0]!.points[0]).toMatchObject({ x: 174, y: 144 });
    twoSteps(dup);

    const copy = dragging();
    copy.ctl.key(key('c'));
    copy.pen.release();
    expect(copy.ann()).toEqual(copy.moved);
    expect(copy.pageHistory.sizes.undo).toBe(1);
    expect(copy.ctl.entry).toMatchObject({ from: { x: 149, y: 119 } });
  });

  it('"Удалить"', () => {
    const r = dragging();
    r.lasso.deleteSelected();
    r.pen.release();
    expect(r.ann()).toEqual([r.C]);
    twoSteps(r);
  });

  it('"В новый canvas": the strokes are in the block only', () => {
    const r = dragging();
    const obj = r.lasso.toNewCanvas()!;
    r.pen.release();
    expect(r.ann()).toEqual([r.C]);
    expect(obj.strokes).toHaveLength(2);
    expect(obj.strokes[0]!.points[0]!.x + obj.bounds.x).toBe(150);
    twoSteps(r);
  });

  it('another selection ("Выделить всё", a tool change) ends the drag too', () => {
    const r = dragging();
    r.lasso.select(r.page.annotations, r.ann());
    r.pen.release();
    expect(r.ann()).toEqual(r.moved);
    expect(r.pageHistory.sizes.undo).toBe(1);
  });

  it('the lasso of a canvas: Cmd + V during a drag', () => {
    const r = rig();
    r.block.setStrokes([r.A, r.B, r.C]);
    r.state.focus = r.block;
    r.lasso.select(r.block, [r.A, r.B]);
    r.ctl.copy();
    const b = centre([r.A, r.B]);
    const pen = r.hold(toScreen(r.state.innerCam, b), 50, 20, r.block);
    const moved = r.block.strokes.slice();
    r.ctl.key(key('v'));
    pen.release();
    expect(r.block.strokes).toHaveLength(5);
    expect(r.block.strokes.slice(0, 3)).toEqual(moved);
    const history = r.hist(r.block.id);
    expect(history.sizes).toEqual({ undo: 2, redo: 0 });
    const after = r.block.strokes.slice();
    history.undo();
    history.undo();
    expect(r.block.strokes).toEqual([r.A, r.B, r.C]);
    history.redo();
    history.redo();
    expect(r.block.strokes).toEqual(after);
  });

  it('a command that has nothing to do leaves the pen alone', () => {
    const r = rig();
    for (const k of ['c', 'x', 'd', 'v']) r.ctl.key(key(k));
    r.ctl.copy();
    r.ctl.cut();
    r.ctl.duplicate();
    r.ctl.paste();
    expect(r.state.penFinished).toBe(0);
  });
});

describe('a command while a stroke is being drawn: the stroke goes on and is saved at pen up', () => {
  const key = (k: string): KeyLike => ({ key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {} });

  /** The pen draws on the sheet and stays down; `lift` goes on and ends the stroke, as the app would. */
  function draw(r: ReturnType<typeof rig>, target: 'annotations' | CanvasObject = 'annotations') {
    const cam = target === 'annotations' ? { x: 0, y: 0, scale: 1 } : r.state.innerCam;
    const g = new InkGesture(r.penHost, target, cam, { color: 0x2e9e44ff, widthPx: 3 }, [pt(300, 300)]);
    r.state.pen = g;
    g.move([pt(320, 305)], []);
    return {
      gesture: g,
      lift: () => {
        r.state.pen?.move([pt(350, 320), pt(380, 330)], []);
        r.state.pen?.up();
        r.state.pen = null;
      },
    };
  }

  /** Two steps, the command's first: undo takes the stroke away, then the command; redo brings both back. */
  function twoSteps(history: History, strokes: () => readonly Stroke[], before: readonly Stroke[]) {
    const after = strokes().slice();
    expect(history.sizes).toEqual({ undo: 2, redo: 0 });
    history.undo();
    expect(strokes()).toEqual(after.slice(0, -1)); // the stroke came last
    history.undo();
    expect(strokes()).toEqual(before);
    history.redo();
    history.redo();
    expect(strokes()).toEqual(after);
  }

  it('a refused paste: the stroke is saved, one step', () => {
    const r = rig();
    r.state.selected = r.block;
    r.ctl.copy();
    r.state.selected = null;
    const pen = draw(r);
    r.state.pageCam = { x: -60_000, y: 0, scale: 1 }; // the paste would go past the ceiling
    r.ctl.key(key('v'));
    expect(r.toasts).toEqual(['Здесь нельзя: страница не больше C']);
    expect(r.state.pen).toBe(pen.gesture);
    pen.lift();
    expect(r.ann()).toHaveLength(4);
    expect(r.pageHistory.sizes).toEqual({ undo: 1, redo: 0 });
  });

  it('a paste of strokes on the page: both are there', () => {
    const r = rig();
    r.lasso.select(r.page.annotations, [r.A, r.B]);
    r.ctl.copy();
    r.lasso.clear();
    const pen = draw(r);
    r.ctl.key(key('v'));
    expect(r.state.pen).toBe(pen.gesture);
    pen.lift();
    expect(r.ann()).toHaveLength(6);
    expect(r.ann()[5]!.color).toBe(0x2e9e44ff);
    expect(r.picked()).toHaveLength(2); // the pasted strokes stay selected
    twoSteps(r.pageHistory, r.ann, [r.A, r.B, r.C]);
  });

  it('a paste of strokes in a canvas: both are there, in the history of the canvas', () => {
    const r = rig();
    r.state.focus = r.block;
    r.lasso.select(r.block, [r.inner]);
    r.ctl.copy();
    r.lasso.clear();
    const pen = draw(r, r.block);
    r.ctl.paste();
    expect(r.state.pen).toBe(pen.gesture);
    pen.lift();
    expect(r.block.strokes).toHaveLength(3);
    expect(r.block.strokes[2]!.color).toBe(0x2e9e44ff);
    expect(r.pageHistory.sizes.undo).toBe(0);
    twoSteps(r.hist(r.block.id), () => r.block.strokes, [r.inner]);
  });

  it('a paste of a block: the block and the stroke', () => {
    const r = rig();
    r.state.selected = r.block;
    r.ctl.copy();
    r.state.selected = null;
    const live = r.page.live.length;
    const pen = draw(r);
    r.ctl.paste();
    pen.lift();
    expect(r.page.live).toHaveLength(live + 1);
    expect(r.ann()).toHaveLength(4);
    expect(r.pageHistory.sizes).toEqual({ undo: 2, redo: 0 });
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
    expect(r.page.live).toHaveLength(live + 1);
    r.pageHistory.undo();
    expect(r.page.live).toHaveLength(live);
  });

  it('the eraser does conflict: its touch ends as its own step before the paste', () => {
    const r = rig();
    r.lasso.select(r.page.annotations, [r.A, r.B]);
    r.ctl.copy();
    r.lasso.clear();
    const g = new EraseGesture(r.penHost, 'annotations', r.state.pageCam, [pt(800, 500)]); // on C
    r.state.pen = g;
    expect(r.ann()).toEqual([r.A, r.B]);
    r.ctl.paste();
    expect(r.state.pen).toBeNull();
    expect(r.ann()).toHaveLength(4);
    expect(r.pageHistory.sizes).toEqual({ undo: 2, redo: 0 });
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B]);
    r.pageHistory.undo();
    expect(r.ann()).toEqual([r.A, r.B, r.C]);
  });
});

describe('the keys while a dialog or a menu is open', () => {
  function press(r: ReturnType<typeof rig>, k: string, dialog: boolean, typing = false) {
    let prevented = 0;
    let all = 0;
    const host: ShortcutHost = {
      dialogOpen: () => dialog,
      isTypingField: () => typing,
      lassoOn: () => true,
      selectAll: () => void all++,
      clipboard: (e) => void r.ctl.key(e),
    };
    shortcutKey({ key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: () => void prevented++ }, host);
    return { prevented, all };
  }

  it('Cmd + C, X, V, D, A do nothing and are left to the browser: the clipboard and the page stay as they were', () => {
    const r = rig();
    r.state.selected = r.block;
    const live = r.page.live.length;
    for (const k of ['c', 'x', 'v', 'd', 'a']) expect(press(r, k, true)).toEqual({ prevented: 0, all: 0 });
    expect(r.ctl.entry).toBeNull();
    expect(r.deletedBlocks).toEqual([]);
    expect(r.page.live).toHaveLength(live);
    expect(r.pageHistory.sizes.undo).toBe(0);
    // the same keys without a dialog do work
    expect(press(r, 'c', false)).toEqual({ prevented: 1, all: 0 });
    expect(r.ctl.entry?.kind).toBe('blocks');
    expect(press(r, 'a', false)).toEqual({ prevented: 1, all: 1 });
  });

  it('in the keyboard field of a text block the browser stays stopped (its paste must not type into the field)', () => {
    const r = rig();
    for (const k of ['c', 'x', 'v', 'd']) expect(press(r, k, true, true)).toEqual({ prevented: 1, all: 0 });
    expect(press(r, 'a', true, true)).toEqual({ prevented: 0, all: 0 });
    expect(r.ctl.entry).toBeNull();
  });
});

describe('the panels', () => {
  interface Node {
    className: string;
    innerHTML: string;
    textContent: string;
    disabled: boolean;
    children: Node[];
    classList: { add(c: string): void; toggle(c: string, f?: boolean): void; contains(c: string): boolean };
    setAttribute(): void;
    addEventListener(type: string, f: () => void): void;
    click(): void;
    appendChild(c: Node): Node;
    getBoundingClientRect(): { height: number; top: number };
  }

  function fakeNode(): Node {
    const cls = new Set<string>();
    let click: (() => void) | undefined;
    const node: Node = {
      className: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      children: [],
      classList: {
        add: (c: string) => void cls.add(c),
        toggle: (c: string, f?: boolean) => void ((f ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)),
        contains: (c: string) => cls.has(c),
      },
      setAttribute() {},
      addEventListener: (type: string, f: () => void) => void (type === 'click' && (click = f)),
      click: () => click?.(),
      appendChild(c) {
        node.children.push(c);
        return c;
      },
      getBoundingClientRect: () => ({ height: 0, top: 0 }),
    };
    return node;
  }

  function bars() {
    vi.stubGlobal('document', { createElement: () => fakeNode() });
    const [pen, page, text] = [fakeNode(), fakeNode(), fakeNode()];
    const calls: string[] = [];
    const nothing = () => {};
    const tools = initialTools();
    const t = new Toolbars(tools, pen as never, page as never, text as never, () => {}, {
      undo: nothing,
      redo: nothing,
      deleteWord: nothing,
      copy: nothing,
      cut: nothing,
      duplicate: nothing,
      keyboard: nothing,
      selectAll: () => void calls.push('all'),
      paste: nothing,
    });
    const by = (bar: Node, label: string) => bar.children.find((c) => c.textContent === label || c.innerHTML === label)!;
    return { t, tools, pen, page, text, by, calls };
  }

  it('"Лассо" stands next to "Быстрое перо" on the page panel and picks the tool', () => {
    const r = bars();
    const labels = r.page.children.map((c) => c.innerHTML);
    expect(labels.indexOf('Лассо')).toBe(labels.indexOf('Быстрое перо') + 1);
    r.by(r.page, 'Лассо').click();
    expect(r.tools.pageTool).toBe('lasso');
  });

  it('"Выделить всё": only while the lasso is the tool, off without strokes', () => {
    const r = bars();
    const state = (bar: Node) => {
      const b = r.by(bar, 'Выделить всё');
      return [!b.classList.contains('hidden'), !b.disabled];
    };
    const update = (mode: 'page' | 'canvas' | 'text', has: boolean) => r.t.update(mode, true, false, false, false, false, false, has);
    expect(r.by(r.text, 'Выделить всё')).toBeUndefined();
    update('page', true); // quick pen
    expect(state(r.page)[0]).toBe(false);
    r.tools.pageTool = 'lasso';
    update('page', true);
    expect(state(r.page)).toEqual([true, true]);
    expect(state(r.pen)[0]).toBe(false);
    update('page', false);
    expect(state(r.page)).toEqual([true, false]);
    update('canvas', true); // the canvas pen
    expect(state(r.pen)[0]).toBe(false);
    expect(state(r.page)[0]).toBe(false);
    r.tools.focusTool = 'lasso';
    update('canvas', true);
    expect(state(r.pen)).toEqual([true, true]);
    update('canvas', false);
    expect(state(r.pen)).toEqual([true, false]);
    update('text', true);
    expect([state(r.pen)[0], state(r.page)[0]]).toEqual([false, false]);
    r.by(r.pen, 'Выделить всё').click();
    r.by(r.page, 'Выделить всё').click();
    expect(r.calls).toEqual(['all', 'all']);
  });
});

