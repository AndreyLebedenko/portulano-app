// A finger tap on the page picks "Выбор" (app/tapSelect.ts): the chain from the pointers through the input
// processor and the app's own onInput, toolsChanged and tap host to the real toolbars, selection and lasso.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { LassoTool } from '../src/app/lassoTool';
import type { PenHost } from '../src/app/penTools';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import { TapSelect, type TapSelectHost } from '../src/app/tapSelect';
import type { PageTool } from '../src/app/toolbars';
import { DOUBLE_TAP_MS } from '../src/input/doubleTap';
import { InputProcessor } from '../src/input/processor';
import type { InputEvent, PointerKind, RawPointer } from '../src/input/types';
import { Page, type Block } from '../src/model/page';
import { toScreen, type Camera, type Vec } from '../src/view/camera';
import { by, fakeNode, panelsRig } from './helpers/fakePanels';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const method = <T>(name: string) => Reflect.get(App.prototype, name) as T;

/** Page points: inside block A, inside block B, off every block. */
const IN_A = { x: 100, y: 100 };
const IN_B = { x: 1100, y: 100 };
const EMPTY = { x: 800, y: 700 };

/** The app without a screen: its input routing and tool handling on fake panels, a real page and real tools. */
function rig(tool: PageTool = 'quickPen') {
  const panels = panelsRig(() => method<() => void>('toolsChanged').call(app));
  let n = 0;
  const page = new Page({ pageId: 'p', projectId: 'pr', title: 't' }, () => 1, () => `id${n++}`);
  const a = page.addCanvas({ x: 0, y: 0, w: 640, h: 420 })!;
  const b = page.addText({ x: 1000, y: 80 })!;
  const pageCam: Camera = { x: 50, y: 40, scale: 0.5 };
  const host = { page, pageCam, redrawMain() {} } as unknown as SelectHost;
  const bar = fakeNode();
  panels.tools.pageTool = tool;
  const entered: Block[] = [];
  const exits = vi.fn();
  const app = {
    session: { page },
    page,
    pageCam,
    focus: null as Block | null,
    toolbars: { state: panels.tools },
    select: new SelectTool(host, bar as unknown as HTMLElement),
    lasso: new LassoTool(host as PenHost, fakeNode() as unknown as HTMLElement),
    text: { exitsOnDoubleTap: () => app.focus?.kind === 'text' },
    tapSelect: undefined as unknown as TapSelect,
    updateUi: () => panels.bars.update(app.focus?.kind ?? 'page', true, false, false),
    enterFocus(o: Block) {
      app.select.clear();
      app.lasso.clear();
      app.focus = o;
      entered.push(o);
      app.updateUi();
    },
    exitFocus: exits,
    finishAnim() {},
    languageSwitch: { active: false },
  };
  app.tapSelect = new TapSelect(method<() => TapSelectHost>('makeTapSelectHost').call(app));
  app.updateUi();

  const input = new InputProcessor();
  let now = 1000;
  let id = 10;
  const send = (phase: RawPointer['phase'], pointer: number, p: Vec, t: number, kind: PointerKind = 'touch') => {
    const events: InputEvent[] = input.handle({ phase, id: pointer, pointerType: kind, t, points: [{ ...p, t, pressure: 0.5, pointerType: kind }] });
    for (const e of events) method<(e: InputEvent) => void>('onInput').call(app, e);
  };
  /** One finger tap at a page point, `after` ms from the previous one. */
  const tap = (at: Vec, after = 1000) => {
    const p = toScreen(pageCam, at);
    now += after;
    id++;
    send('down', id, p, now);
    now += 50;
    send('up', id, p, now);
  };
  return {
    app,
    a,
    b,
    bar,
    panels,
    entered,
    exits,
    tap,
    send,
    doubleTap(at: Vec) {
      tap(at);
      tap(at, 100);
    },
    leave() {
      app.focus = null;
      app.updateUi();
    },
    /** The arrow button of the column. */
    arrow: () => by(panels.column, 'Выбор').click(),
    state: () => [panels.tools.pageTool, app.select.selected] as const,
  };
}

const OTHER_TOOLS: PageTool[] = ['quickPen', 'eraser', 'lasso', 'newCanvas', 'newText'];

describe('a finger tap on a block with another tool of the page', () => {
  it.each(OTHER_TOOLS)('%s: "Выбор" with that block selected, another tap another block, empty space brings the tool back', (tool) => {
    const r = rig(tool);
    r.tap(IN_A);
    expect(r.state()).toEqual(['select', r.a]);
    expect(by(r.panels.column, 'Выбор').classList.contains('on')).toBe(true);
    r.tap(IN_B);
    expect(r.state()).toEqual(['select', r.b]);
    r.tap(EMPTY);
    expect(r.state()).toEqual([tool, null]);
    expect(by(r.panels.column, 'Выбор').classList.contains('on')).toBe(false);
    r.tap(EMPTY);
    expect(r.state()).toEqual([tool, null]);
  });

  it('the first tap already selects: nothing waits for a second one', () => {
    const r = rig();
    r.tap(IN_A);
    expect(r.state()).toEqual(['select', r.a]);
  });
});

describe('when "Выбор" was picked by a button or by the program', () => {
  it('empty space only takes the selection off', () => {
    const r = rig();
    r.arrow();
    r.tap(IN_A);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('the arrow pressed again after a finger tap forgets the tool of before', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    r.arrow();
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('another tool picked after a finger tap is the one remembered next', () => {
    const r = rig('quickPen');
    r.tap(IN_A);
    by(r.panels.pagebar, 'Лассо').click();
    r.tap(IN_B);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['lasso', null]);
  });

  it('a pick in the style panel is a choice of a tool too', () => {
    const r = rig('eraser');
    r.arrow();
    by(r.panels.pagebar, 'Стиль пера').click();
    by(r.panels.stylebar, 'Синий').click();
    r.tap(IN_A);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['quickPen', null]);
  });

  it('the program picks it after a paste: nothing to go back to', () => {
    const r = rig('quickPen');
    r.app.tapSelect.switchTo('select');
    r.tap(IN_A);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('a paste while a finger tap has "Выбор" on keeps the tool of before; a paste of strokes (lasso) forgets it', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    r.app.tapSelect.switchTo('select');
    r.tap(EMPTY);
    expect(r.state()).toEqual(['eraser', null]);

    r.tap(IN_A);
    r.app.tapSelect.switchTo('lasso');
    expect(r.state()).toEqual(['lasso', null]);
    r.app.tapSelect.switchTo('select');
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('a tool of canvas focus is not a tool of the page: the memory stays', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    r.app.enterFocus(r.a);
    by(r.panels.penbar, 'Лассо').click();
    r.leave();
    r.tap(EMPTY);
    expect(r.state()).toEqual(['eraser', null]);
  });
});

describe('a double-tap on a block', () => {
  it.each(OTHER_TOOLS)('%s: enters focus and leaves the tool as before its first tap, nothing remembered', (tool) => {
    const r = rig(tool);
    r.doubleTap(IN_A);
    expect(r.entered).toEqual([r.a]);
    r.leave();
    expect(r.state()).toEqual([tool, null]);
    r.arrow();
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('with "Выбор" on by a finger tap: it stays on, with the same tool to go back to', () => {
    const r = rig('eraser');
    r.tap(IN_B);
    r.doubleTap(IN_A);
    r.leave();
    expect(r.state()).toEqual(['select', null]);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['eraser', null]);
  });

  it('with "Выбор" picked by the button: nothing to go back to', () => {
    const r = rig();
    r.arrow();
    r.doubleTap(IN_A);
    r.leave();
    r.tap(EMPTY);
    expect(r.state()).toEqual(['select', null]);
  });

  it('the first tap just off the block, which brought the tool back, is taken back too', () => {
    const r = rig('eraser');
    r.tap(IN_B);
    r.tap({ x: -10, y: 100 });
    expect(r.state()).toEqual(['eraser', null]);
    r.tap(IN_B);
    r.tap({ x: -10, y: 100 });
    r.tap({ x: 10, y: 100 }, 100); // the pair, 10 screen px apart
    expect(r.entered).toEqual([r.a]);
    r.leave();
    expect(r.state()).toEqual(['select', null]);
    r.tap(EMPTY);
    expect(r.state()).toEqual(['eraser', null]);
  });

  it('off every block the second tap is one more tap', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    r.doubleTap(EMPTY);
    expect(r.state()).toEqual(['eraser', null]);
    expect(r.entered).toEqual([]);

    r.tap({ x: 10, y: 100 });
    r.tap({ x: -10, y: 100 }, 100);
    expect(r.state()).toEqual(['eraser', null]);
  });

  it('a button between the two taps: the choice is not taken back', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    by(r.panels.pagebar, 'Лассо').click();
    r.tap(IN_A, 100);
    expect(r.entered).toEqual([r.a]);
    r.leave();
    expect(r.state()).toEqual(['lasso', null]);
  });
});

describe('what does not select', () => {
  it('a tap in focus; a double-tap there still leaves a text block', () => {
    const r = rig('eraser');
    r.app.enterFocus(r.b);
    r.tap(IN_A);
    expect(r.state()).toEqual(['eraser', null]);
    r.doubleTap(EMPTY);
    expect(r.exits).toHaveBeenCalledTimes(1);
  });

  it('a first tap in focus, the second on the page: no older state comes back', () => {
    const r = rig('eraser');
    r.tap(IN_A);
    r.tap(EMPTY);
    r.app.enterFocus(r.a);
    r.tap(IN_A);
    r.leave();
    r.app.toolbars.state.pageTool = 'newText';
    r.tap(IN_A, 100);
    r.leave();
    expect(r.state()).toEqual(['newText', null]);
  });

  it('a pan, a pinch, a finger during or just after the pen, a pen tap', () => {
    const r = rig('eraser');
    const at = toScreen(r.app.pageCam, IN_A);
    const near = { x: at.x + 40, y: at.y };
    r.send('down', 1, at, 100);
    r.send('move', 1, near, 120);
    r.send('move', 1, at, 140);
    r.send('up', 1, at, 160);
    r.send('down', 2, at, 1000);
    r.send('down', 3, near, 1005);
    r.send('up', 3, near, 1050);
    r.send('up', 2, at, 1060);
    expect(r.state()).toEqual(['eraser', null]);

    // The routing of the pen needs a screen: here only the processor sees it.
    const input = new InputProcessor();
    const raw = (phase: RawPointer['phase'], id: number, kind: PointerKind, t: number) =>
      input.handle({ phase, id, pointerType: kind, t, points: [{ ...at, t, pressure: 0.5, pointerType: kind }] }).map((e) => e.type);
    expect(raw('down', 4, 'pen', 0)).toEqual(['penDown']);
    expect(raw('down', 5, 'touch', 10)).toEqual([]);
    expect(raw('up', 5, 'touch', 60)).toEqual([]);
    expect(raw('up', 4, 'pen', 70)).toEqual(['penUp']);
    expect(raw('down', 6, 'touch', 100)).toEqual([]);
    expect(raw('up', 6, 'touch', 150)).toEqual([]);
  });
});

describe('the rest of the page around the tap', () => {
  it('a lasso selection goes when the tap picks "Выбор", and stays after a tap on empty space', () => {
    const r = rig('lasso');
    const stroke = { tool: 0, color: 0xff, width: 2, quantStep: 1 / 16, points: [{ x: 700, y: 600, pressure: 0.5, tiltX: 0, tiltY: 0, t: 0 }] };
    const sheet = r.app.page.annotations;
    sheet.setStrokes([stroke]);
    r.app.lasso.select(sheet, [stroke]);
    r.tap(EMPTY);
    expect(r.app.lasso.active).toBe(true);
    r.tap(IN_A);
    expect(r.app.lasso.active).toBe(false);
  });

  it('the panel of the selection lets the second tap through for the time of a double-tap', () => {
    const r = rig();
    r.tap(IN_A);
    expect(r.bar.classList.contains('passthrough')).toBe(true);
    vi.advanceTimersByTime(DOUBLE_TAP_MS - 1);
    r.tap(IN_B);
    vi.advanceTimersByTime(DOUBLE_TAP_MS - 1);
    expect(r.bar.classList.contains('passthrough')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(r.bar.classList.contains('passthrough')).toBe(false);
  });
});
