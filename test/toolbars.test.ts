// Step 11 (Р-5.6): the compact panels. What stands where in each mode, the group of the new blocks, the panel of
// "Стиль пера", "Меню", the place of the column, and the diagnostics panel that the menu opens.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiagPanel, type DiagHost } from '../src/app/diagPanel';
import { icon } from '../src/app/icons';
import { colorHex, COLORS, WIDTHS_PX } from '../src/app/scene';
import type { BarMode } from '../src/app/toolbars';
import { buttons, by, fakeNode, panelsRig, shown, shownTitles, titles, type FakeNode } from './helpers/fakePanels';

afterEach(() => vi.unstubAllGlobals());

type Rig = ReturnType<typeof panelsRig>;

const update = (r: Rig, mode: BarMode, o: { ready?: boolean; undo?: boolean; redo?: boolean; paste?: boolean } = {}) =>
  r.bars.update(mode, o.ready ?? true, o.undo ?? false, o.redo ?? false, false, false, o.paste ?? false, false);

describe('the column at the right edge', () => {
  it('the order, with "Выйти из фокуса" at the place of "Выбор" and "Показать" last', () => {
    const r = panelsRig();
    expect(titles(r.column)).toEqual(['Меню', 'Выбор', 'Выйти из фокуса', 'Отменить', 'Повторить', 'Вставить', 'Показать']);
  });

  it('what is shown outside focus, in canvas focus and in text focus', () => {
    const r = panelsRig();
    update(r, 'page', { paste: true });
    expect(shownTitles(r.column)).toEqual(['Меню', 'Выбор', 'Отменить', 'Повторить', 'Вставить', 'Показать']);
    update(r, 'canvas', { paste: true });
    expect(shownTitles(r.column)).toEqual(['Меню', 'Выйти из фокуса', 'Отменить', 'Повторить', 'Вставить', 'Показать']);
    update(r, 'text', { paste: true });
    expect(shownTitles(r.column)).toEqual(['Меню', 'Выйти из фокуса', 'Отменить', 'Повторить', 'Показать']);
  });

  it('"Вставить" and "Показать" keep their places while hidden (the class that style.css turns invisible)', () => {
    const r = panelsRig();
    update(r, 'page');
    expect(shown(by(r.column, 'Вставить'))).toBe(false);
    expect(by(r.column, 'Вставить').classList.contains('keep-slot')).toBe(true);
  });

  it('"Отменить" and "Повторить" work in every mode and are off when there is nothing to do', () => {
    const r = panelsRig();
    for (const mode of ['page', 'canvas', 'text'] as const) {
      update(r, mode, { undo: true });
      expect([by(r.column, 'Отменить').disabled, by(r.column, 'Повторить').disabled]).toEqual([false, true]);
      update(r, mode, { redo: true });
      expect([by(r.column, 'Отменить').disabled, by(r.column, 'Повторить').disabled]).toEqual([true, false]);
      for (const bar of [r.penbar, r.pagebar, r.textbar]) expect(titles(bar)).not.toContain('Отменить');
    }
    by(r.column, 'Отменить').click();
    by(r.column, 'Повторить').click();
    by(r.column, 'Выйти из фокуса').click();
    expect(r.calls).toEqual(['undo', 'redo', 'exit']);
  });

  it('"Выбор" picks the tool and is highlighted while it is on', () => {
    const r = panelsRig();
    update(r, 'page');
    expect(by(r.column, 'Выбор').classList.contains('on')).toBe(false);
    by(r.column, 'Выбор').click();
    update(r, 'page');
    expect([r.tools.pageTool, r.state.changes]).toEqual(['select', 1]);
    expect(by(r.column, 'Выбор').classList.contains('on')).toBe(true);
  });

  it('it is put by placeColumn, the menu at the same height, and reports the strip it takes', () => {
    const r = panelsRig();
    r.column.rect = { width: 52, height: 292, left: 1120, top: 264 };
    expect(r.bars.layoutColumn(1180, 820, 168, 0)).toBe(68);
    expect([r.column.style.top, r.menu.style.top, r.column.style.gridTemplateColumns]).toEqual(['264px', '264px', 'repeat(1, 44px)']);
    r.column.rect = { width: 148, height: 100, left: 696, top: 8 };
    expect(r.bars.layoutColumn(852, 390, 8, 276)).toBe(164);
    expect(r.column.style.gridTemplateColumns).toBe('repeat(3, 44px)');
  });
});

describe('the bottom panels', () => {
  it('one panel per mode; none before the page is loaded', () => {
    const r = panelsRig();
    const seen = () => [shown(r.pagebar), shown(r.penbar), shown(r.textbar)];
    update(r, 'page');
    expect(seen()).toEqual([true, false, false]);
    update(r, 'canvas');
    expect(seen()).toEqual([false, true, false]);
    update(r, 'text');
    expect(seen()).toEqual([false, false, true]);
    update(r, 'page', { ready: false });
    expect(seen()).toEqual([false, false, false]);
  });

  it('every button is a pictogram with its name in aria-label and title, drawn in currentColor', () => {
    const r = panelsRig();
    update(r, 'page');
    const all = [r.column, r.pagebar, r.penbar, r.textbar].flatMap(buttons);
    for (const b of all) {
      expect(b.innerHTML).toMatch(/<svg|class="dot"/);
      if (b === (r.show as unknown as FakeNode)) continue; // its name is in index.html
      expect(b.getAttribute('aria-label')).toBe(b.title);
      expect(b.title).not.toBe('');
    }
    expect(r.show.innerHTML).toBe(icon('show'));
    expect(icon('undo')).toContain('stroke="currentColor"');
  });
});

describe('"Новый canvas" and "Новый текст" on the page panel', () => {
  const NEW = [['Новый canvas', 'newCanvas'], ['Новый текст', 'newText']] as const;
  const lit = (r: Rig) => buttons(r.pagebar).filter((b) => b.classList.contains('on')).map((b) => b.title);

  it('a group of their own after the pen tools, canvas first; pictograms without labels', () => {
    const r = panelsRig();
    expect(r.pagebar.children.map((g) => [g.className, titles(g)])).toEqual([
      ['group', ['Быстрое перо', 'Стиль пера', 'Ластик', 'Лассо', 'Выделить всё']],
      ['group', ['Новый canvas', 'Новый текст']],
    ]);
    for (const [label, tool] of NEW) {
      const b = by(r.pagebar, label);
      expect([b.innerHTML, b.getAttribute('aria-label'), b.textContent]).toEqual([icon(tool), label, '']);
    }
  });

  it('they are on the page panel only: not in the column, the menu, the pen panel or the text panel', () => {
    const r = panelsRig();
    for (const bar of [r.column, r.menu, r.penbar, r.textbar]) {
      for (const [label] of NEW) expect(titles(bar)).not.toContain(label);
    }
  });

  for (const [label, tool] of NEW) {
    it(`"${label}": picks the tool and is highlighted until the block is put; "Меню" keeps its own pictogram`, () => {
      const r = panelsRig();
      update(r, 'page');
      by(r.pagebar, label).click();
      update(r, 'page');
      expect([r.tools.pageTool, r.state.changes, lit(r)]).toEqual([tool, 1, [label]]);
      expect([by(r.column, 'Меню').innerHTML, by(r.column, 'Меню').classList.contains('on')]).toEqual([icon('menu'), false]);
      r.tools.pageTool = 'quickPen'; // app.ts after the block is put
      update(r, 'page');
      expect(lit(r)).toEqual(['Быстрое перо']);
    });
  }

  it('another tool takes the highlight over', () => {
    const r = panelsRig();
    update(r, 'page');
    by(r.pagebar, 'Новый текст').click();
    by(r.pagebar, 'Ластик').click();
    update(r, 'page');
    expect([r.tools.pageTool, lit(r)]).toEqual(['eraser', ['Ластик']]);
  });

  it('picking one closes the panel of "Стиль пера"', () => {
    const r = panelsRig();
    update(r, 'page');
    by(r.pagebar, 'Стиль пера').click();
    by(r.pagebar, 'Новый canvas').click();
    update(r, 'page');
    expect(shown(r.stylebar)).toBe(false);
  });
});

describe('"Стиль пера"', () => {
  const style = (r: Rig, mode: 'page' | 'canvas') => by(mode === 'page' ? r.pagebar : r.penbar, 'Стиль пера');
  const width = (r: Rig, w: number) => by(r.stylebar, `Толщина ${w}`);
  const colorName = ['Чёрный', 'Синий', 'Красный', 'Зелёный'];
  const color = (r: Rig, i: number) => by(r.stylebar, colorName[i]!);
  /** The app updates the panels after every change of tools. */
  const open = (mode: 'page' | 'canvas') => {
    const r = panelsRig();
    update(r, mode);
    style(r, mode).click();
    return r;
  };

  it('the panel has 3 widths and 4 colours and is closed until the button is tapped; a second tap closes it', () => {
    const r = panelsRig();
    update(r, 'page');
    expect(titles(r.stylebar)).toEqual(['Толщина 2', 'Толщина 4', 'Толщина 8', ...colorName]);
    expect(shown(r.stylebar)).toBe(false);
    style(r, 'page').click();
    expect([shown(r.stylebar), style(r, 'page').classList.contains('on')]).toEqual([true, true]);
    style(r, 'page').click();
    expect([shown(r.stylebar), style(r, 'page').classList.contains('on')]).toEqual([false, false]);
  });

  it('the button shows the colour and, by the size of the dot, the width', () => {
    const r = panelsRig();
    update(r, 'page');
    expect(style(r, 'page').innerHTML).toContain(`width:16px;height:16px;background:${colorHex(COLORS[2])}`);
    expect(style(r, 'canvas').innerHTML).toBe(style(r, 'page').innerHTML);
    r.tools.focusColor = COLORS[1];
    r.tools.focusWidth = WIDTHS_PX[2];
    update(r, 'canvas');
    expect(style(r, 'canvas').innerHTML).toContain(`width:24px;height:24px;background:${colorHex(COLORS[1])}`);
  });

  it('on the page it sets the pen of annotations, switches to the quick pen and stays open for the colour', () => {
    const r = open('page');
    by(r.pagebar, 'Ластик').click();
    update(r, 'page');
    style(r, 'page').click();
    width(r, 8).click();
    update(r, 'page');
    expect([r.tools.annWidth, r.tools.pageTool, shown(r.stylebar)]).toEqual([8, 'quickPen', true]);
    color(r, 1).click();
    update(r, 'page');
    expect([r.tools.annColor, shown(r.stylebar)]).toEqual([COLORS[1], true]);
    expect([r.tools.focusWidth, r.tools.focusColor]).toEqual([WIDTHS_PX[1], COLORS[0]]);
    expect([width(r, 8).classList.contains('on'), width(r, 4).classList.contains('on'), color(r, 1).classList.contains('on'), color(r, 2).classList.contains('on')]).toEqual([true, false, true, false]);
  });

  it('in canvas focus it sets the pen of the canvas and switches to it, the annotations keep theirs', () => {
    const r = panelsRig();
    r.tools.focusTool = 'lasso';
    update(r, 'canvas');
    style(r, 'canvas').click();
    color(r, 3).click();
    update(r, 'canvas');
    width(r, 2).click();
    update(r, 'canvas');
    expect([r.tools.focusTool, r.tools.focusColor, r.tools.focusWidth, shown(r.stylebar)]).toEqual(['pen', COLORS[3], 2, true]);
    expect([r.tools.pageTool, r.tools.annColor, r.tools.annWidth]).toEqual(['quickPen', COLORS[2], WIDTHS_PX[1]]);
  });

  it('closes when the pen touches the sheet, when another tool is picked (by a tap or by the app) and when the mode changes', () => {
    const closed = (act: (r: Rig) => void) => {
      const r = open('page');
      act(r);
      return !shown(r.stylebar) && !style(r, 'page').classList.contains('on');
    };
    expect(closed((r) => r.bars.closeStyle())).toBe(true); // app.ts: pen down on the sheet
    for (const [bar, label] of [['pagebar', 'Ластик'], ['pagebar', 'Лассо'], ['column', 'Выбор']] as const) {
      expect(closed((r) => (by(r[bar], label).click(), update(r, 'page')))).toBe(true);
    }
    expect(closed((r) => ((r.tools.pageTool = 'select'), update(r, 'page')))).toBe(true); // after a paste
    expect(closed((r) => update(r, 'canvas'))).toBe(true);
    expect(closed((r) => update(r, 'text'))).toBe(true);
    expect(closed((r) => update(r, 'page', { ready: false }))).toBe(true);
    expect(closed((r) => by(r.column, 'Меню').click())).toBe(true);
    expect(closed((r) => update(r, 'page', { undo: true }))).toBe(false); // undo and the like leave it
  });
});

describe('"Меню"', () => {
  const button = (r: Rig) => by(r.column, 'Меню');
  const open = (r: Rig) => [shown(r.menu), shown(r.backdrop)];

  it('opens a list of pictograms with labels: "Показать" and "Диагностика", the same in every mode', () => {
    const r = panelsRig();
    update(r, 'page');
    expect(open(r)).toEqual([false, false]);
    button(r).click();
    expect(open(r)).toEqual([true, true]);
    for (const i of r.menu.children) expect(i.innerHTML).toMatch(new RegExp(`^<svg.*</svg><span>${i.title}</span>$`));
    expect(r.menu.children[0]!.innerHTML).toContain(icon('show'));
    for (const mode of ['page', 'canvas', 'text'] as const) {
      update(r, mode);
      if (mode !== 'page') {
        expect(open(r)).toEqual([false, false]); // a change of mode closes it
        button(r).click();
      }
      expect(shownTitles(r.menu)).toEqual(['Показать', 'Диагностика']);
    }
  });

  it('"Показать" of the menu closes the list and calls the action of the show', () => {
    const r = panelsRig();
    update(r, 'canvas');
    button(r).click();
    by(r.menu, 'Показать').click();
    expect([open(r), r.calls]).toEqual([[false, false], ['show']]);
  });

  it('closes on a touch outside it, on a second tap of its button and on a pick', () => {
    const r = panelsRig();
    update(r, 'page');
    button(r).click();
    r.backdrop.fire('pointerdown');
    expect(open(r)).toEqual([false, false]);
    button(r).click();
    button(r).click();
    expect(open(r)).toEqual([false, false]);
    button(r).click();
    by(r.menu, 'Диагностика').click();
    expect([open(r), r.calls, r.tools.pageTool]).toEqual([[false, false], ['diagnostics'], 'quickPen']);
  });
});

describe('the diagnostics panel', () => {
  it('is opened by the app (the menu) and closed by its own button', () => {
    const ids = new Map<string, FakeNode>();
    const get = (id: string) => ids.get(id) ?? (ids.set(id, fakeNode()), ids.get(id)!);
    get('diag').classList.add('hidden');
    vi.stubGlobal('document', { getElementById: get });
    const host = { state: () => ({ diag: { eventToFrameSummary: () => ({ mean: 0, p95: 0, n: 0 }), longestFrame: () => ({ interval: 0, work: 0 }), avgCoalesced: () => 0, penRate: () => 0, fps: () => 0 }, previews: { count: 0, bytes: 0, queued: 0, building: false }, page: null, block: null, errors: [], pageScale: 1, innerScale: 1 }) } as unknown as DiagHost;
    const panel = new DiagPanel(host);
    panel.open();
    expect(shown(get('diag'))).toBe(true);
    expect(get('diag-text').textContent).toContain('Масштаб страницы');
    get('diag-close').click();
    expect(shown(get('diag'))).toBe(false);
  });
});
