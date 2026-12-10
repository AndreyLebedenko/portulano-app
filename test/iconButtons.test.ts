// The other buttons that carry a pictogram instead of text (after step 11): the panel of a selected block,
// "Поделиться файлом" of the export, and "Download" / "New frame" of the viewer page.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { icon, type IconName } from '../src/app/icons';
import { PageTransfer, type TransferHost } from '../src/app/pageTransfer';
import { SelectTool, type SelectHost } from '../src/app/selectTool';
import type { Block } from '../src/model/page';
import { dictionaries } from '../src/viewer/i18n';
import { mountViewer } from '../src/viewer/viewer';
import { ViewerModel } from '../src/viewer/viewerModel';
import { fakeNode, shown, type FakeNode } from './helpers/fakePanels';

beforeEach(() => vi.stubGlobal('document', { createElement: () => fakeNode() }));
afterEach(() => vi.unstubAllGlobals());

const face = (b: FakeNode) => [b.title, b.getAttribute('aria-label'), b.innerHTML, b.textContent];
const pictogram = (label: string, name: IconName) => [label, label, icon(name), ''];

describe('the panel of a selected block', () => {
  function build() {
    const bar = fakeNode();
    const calls: string[] = [];
    const act = (name: string) => () => void calls.push(name);
    const host = { redrawMain() {}, enterFocus: act('focus') } as unknown as SelectHost;
    const tool = new SelectTool(host, bar as unknown as HTMLElement, { copy: act('copy'), cut: act('cut'), duplicate: act('duplicate') });
    const deleted = vi.spyOn(tool, 'deleteSelected').mockImplementation(act('delete'));
    return { bar, tool, calls, deleted };
  }

  it('"Фокус", "Копировать", "Вырезать", "Дублировать", "Удалить": pictograms without labels', () => {
    const { bar } = build();
    expect(bar.children.map(face)).toEqual([
      pictogram('Фокус', 'focus'),
      pictogram('Копировать', 'copy'),
      pictogram('Вырезать', 'cut'),
      pictogram('Дублировать', 'duplicate'),
      pictogram('Удалить', 'delete'),
    ]);
  });

  it('each does its own command', () => {
    const { bar, tool, calls } = build();
    tool.select({ id: 'block' } as unknown as Block);
    for (const b of bar.children) b.click();
    expect(calls).toEqual(['focus', 'copy', 'cut', 'duplicate', 'delete']);
  });
});

describe('"Поделиться файлом" of the export', () => {
  it('a pictogram right after "Выгрузить", hidden until a file waits for it', () => {
    const row = fakeNode();
    const exportButton = row.appendChild(fakeNode('Выгрузить .wbpage'));
    const importButton = row.appendChild(fakeNode('Загрузить .wbpage'));
    new PageTransfer({} as TransferHost, exportButton as unknown as HTMLElement, importButton as unknown as HTMLElement);
    const share = row.children[1]!;
    expect(face(share)).toEqual(pictogram('Поделиться файлом', 'share'));
    expect(shown(share)).toBe(false);
  });
});

describe('the buttons of the viewer page', () => {
  for (const [lang, strings] of Object.entries(dictionaries)) {
    it(`${lang}: "Download" ends the top bar, "New frame" is on the frame; pictograms, the names in aria-label and title`, () => {
      const root = fakeNode();
      const model = new ViewerModel();
      const latest = vi.spyOn(model, 'showLatest');
      mountViewer(root as unknown as HTMLElement, model, { strings, frameUrl: () => '', fileName: () => '' });
      const [bar, stage] = root.children as [FakeNode, FakeNode];
      expect(bar.children.map((c) => c.className.split(' ')[0])).toEqual(['status', 'counter', 'icon']);
      const download = bar.children[2]!;
      const fresh = stage.children[2]!;
      expect([face(download), face(fresh)]).toEqual([pictogram(strings.download, 'download'), pictogram(strings.newFrame, 'newFrame')]);
      expect([download.classList.contains('download'), fresh.classList.contains('fresh')]).toEqual([true, true]);
      // no frame yet: neither is on the screen
      expect([shown(download), shown(fresh)]).toEqual([false, false]);
      fresh.click();
      expect(latest).toHaveBeenCalledTimes(1);
    });
  }
});
