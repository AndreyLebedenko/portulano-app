// The language of the app (Р-4.6): which one it starts with, and that the places the author reads take their
// words from the dictionary of that language. Switching it is in languageSwitch.test.ts; that no Russian text is
// left outside the dictionaries, in noRussianOutsideDictionaries.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectRoot, readText } from '../build/pwaBuild.mjs';
import { installText } from '../src/app/installBanner';
import { localizePage } from '../src/app/localize';
import { openTestPage, openUserPage } from '../src/app/session';
import { relayErrorText, statusText } from '../src/app/showControl';
import { PageStore } from '../src/app/storage';
import { shellDiagLines } from '../src/app/swClient';
import { readZip } from '../src/format/zip';
import { LANG_KEY, chooseLanguage, dictionaries, lang, setLanguage, storeLanguage, storedLanguage, t } from '../src/i18n';
import { enCount, ruPlural } from '../src/i18n/plural';
import { RelayError } from '../src/app/relayClient';
import { fakeNode, panelsRig, titles, type FakeNode } from './helpers/fakePanels';

const CYRILLIC = /\p{Script=Cyrillic}/u;

beforeEach(() => setLanguage('ru'));
afterEach(() => {
  setLanguage('ru');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the language the app starts with', () => {
  it('is the browser\'s, by the rule of the viewer page: the first of the two in its list, English if neither', () => {
    expect(chooseLanguage(null, { languages: ['de', 'ru-RU', 'en'] })).toBe('ru');
    expect(chooseLanguage(null, { languages: ['en-GB', 'ru'] })).toBe('en');
    expect(chooseLanguage(null, { languages: ['de', 'fr'] })).toBe('en');
    expect(chooseLanguage(null, { language: 'ru' })).toBe('ru');
    expect(chooseLanguage(null, {})).toBe('en');
  });

  it('is the one picked by hand when there is one; anything else stored is ignored', () => {
    expect(chooseLanguage('ru', { languages: ['en'] })).toBe('ru');
    expect(chooseLanguage('en', { languages: ['ru'] })).toBe('en');
    expect(chooseLanguage('de', { languages: ['ru'] })).toBe('ru');
    expect(chooseLanguage('', { languages: ['ru'] })).toBe('ru');
  });

  it('the pick is kept on the device and read at the next start', () => {
    const kept = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    expect(storedLanguage(storage)).toBeNull();
    expect(storeLanguage('en', storage)).toBe(true);
    expect([...kept]).toEqual([[LANG_KEY, 'en']]);
    expect(chooseLanguage(storedLanguage(storage), { languages: ['ru'] })).toBe('en');
  });

  it('a storage that refuses is not fatal: no choice is read, writing says no', () => {
    const closed = () => {
      throw new Error('denied');
    };
    expect(storedLanguage(closed)).toBeNull();
    expect(storeLanguage('en', closed)).toBe(false);
  });

  it('setLanguage turns the dictionary', () => {
    setLanguage('en');
    expect([lang, t.tools.menu]).toEqual(['en', 'Menu']);
    setLanguage('ru');
    expect([lang, t.tools.menu]).toEqual(['ru', 'Меню']);
  });
});

describe('the dictionaries', () => {
  /** Every text of a dictionary, the functions called with a number for each parameter. */
  const texts = (v: unknown, path = ''): [string, string][] => {
    if (typeof v === 'string') return [[path, v]];
    if (typeof v === 'function') return [[path, String(v(...Array.from({ length: v.length }, () => 1)))]];
    return Object.entries(v as object).flatMap(([k, x]) => texts(x, `${path}.${k}`));
  };

  it('have the same keys, and no text is empty', () => {
    const ru = texts(dictionaries.ru);
    const en = texts(dictionaries.en);
    expect(en.map(([k]) => k)).toEqual(ru.map(([k]) => k));
    for (const [k, v] of [...ru, ...en]) expect(v, k).not.toBe('');
  });

  it('the English one has no Russian letters', () => {
    for (const [k, v] of texts(dictionaries.en)) expect(v, k).not.toMatch(CYRILLIC);
  });

  it('numbers agree with their words in Russian', () => {
    const word = (n: number) => ruPlural(n, 'кадр', 'кадра', 'кадров');
    expect([1, 2, 5, 11, 12, 21, 22, 25, 101, 111].map(word)).toEqual(['кадр', 'кадра', 'кадров', 'кадров', 'кадров', 'кадр', 'кадра', 'кадров', 'кадр', 'кадров']);
    const reset = (n: number) => dictionaries.ru.show.reset('причина', n);
    expect(reset(1)).toContain('ещё 1 кадр в очереди потерян.');
    expect(reset(3)).toContain('ещё 3 кадра в очереди потеряны.');
    expect(reset(20)).toContain('ещё 20 кадров в очереди потеряны.');
    expect(reset(0)).toBe('Кадр не отправлен: причина. Показ сброшен. Начните новый показ');
    expect(dictionaries.ru.diag.checkBlock('a', 1, 1, 122)).toContain('122 байта');
  });

  it('numbers agree with their words in English', () => {
    expect([enCount(0, 'block'), enCount(1, 'block'), enCount(2, 'block')]).toEqual(['0 blocks', '1 block', '2 blocks']);
    expect(dictionaries.en.show.reset('why', 1)).toContain(', 1 more queued frame lost.');
    expect(dictionaries.en.show.reset('why', 2)).toContain(', 2 more queued frames lost.');
    expect(dictionaries.en.transfer.info('a', '1.0', 1)).toBe('a: 1.0 KB, 1 block');
    expect(dictionaries.en.page.testOpened('T', 1)).toBe('T: 1 canvas.');
    expect(dictionaries.en.page.testOpened('T', 20)).toBe('T: 20 canvases.');
  });

  it('the largest page is written in the way of the language', () => {
    expect(dictionaries.en.page.ceiling(20480)).toBe('20,480 × 20,480');
    expect(dictionaries.ru.page.ceiling(20480)).toBe('20\u00a0480 × 20\u00a0480'); // no-break spaces in the numbers
  });
});

describe('the places the author reads, in English', () => {
  beforeEach(() => setLanguage('en'));

  it('the panels and the menu; the menu offers the other language in its own name', () => {
    const r = panelsRig();
    expect(titles(r.column)).toEqual(['Menu', 'Select', 'Exit focus', 'Undo', 'Redo', 'Paste']);
    expect(titles(r.pagebar)).toEqual(['Quick pen', 'Pen style', 'Eraser', 'Lasso', 'Select all', 'New canvas', 'New text block']);
    expect(titles(r.penbar)).toEqual(['Pen', 'Pen style', 'Eraser', 'Lasso', 'Select all']);
    expect(titles(r.textbar)).toEqual(['Keyboard', 'Copy', 'Cut', 'Duplicate', 'Delete word', 'Paste']);
    expect(titles(r.stylebar)).toEqual(['Width 2', 'Width 4', 'Width 8', 'Black', 'Blue', 'Red', 'Green']);
    expect(titles(r.menu)).toEqual(['Show', 'Diagnostics', 'Русский']);
    expect((r.menu.children[2] as FakeNode & { lang: string }).lang).toBe('ru');
    r.menu.children[2]!.click();
    expect(r.calls).toEqual(['language']);
  });

  it('on the Russian interface the item is "English"', () => {
    setLanguage('ru');
    const r = panelsRig();
    expect(titles(r.menu)).toEqual(['Показать', 'Диагностика', 'English']);
    expect((r.menu.children[2] as FakeNode & { lang: string }).lang).toBe('en');
  });

  it('the state of a show, the relay errors, the diagnostics of the shell, the install banner, the archive errors', async () => {
    expect(statusText({ sent: 3, queued: 2, waiting: true })).toBe('no connection, 3 sent, 2 queued');
    expect(relayErrorText(new RelayError('offline'))).toBe('no connection to the relay');
    expect(shellDiagLines('v1', { sw: 'dev', updateWaiting: false, persisted: true }, false)).toEqual([
      'Version: v1',
      'Offline (Service Worker): no — development mode (npm run dev)',
      'Persistent storage: yes',
      'Launched as: browser tab',
    ]);
    expect(installText('ios')).toMatch(/home screen.*Add to Home Screen/);
    await expect(readZip(new Uint8Array(0))).rejects.toThrow('the file is not a zip archive');
  });

  it('the title of a new page and of the К-5 test page are in the language of the moment', async () => {
    vi.spyOn(PageStore, 'open').mockRejectedValue(new Error('none'));
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
    const user = await openUserPage(() => {});
    expect(user.session.page.title).toBe('My page');
    expect(user.errors).toEqual(['IndexedDB is unavailable: Error: none. Changes are not saved.']);
    const progress: string[] = [];
    const test = await openTestPage(() => {}, (text) => progress.push(text));
    expect(test.session.page.title).toBe('Test page K-5');
    expect(progress[0]).toMatch(/^Generating the test page: canvas 1 \/ \d+$/);
    setLanguage('ru');
    expect((await openUserPage(() => {})).session.page.title).toBe('Моя страница');
  }, 20_000);
});

describe('the elements of index.html', () => {
  const html = readText(`${projectRoot()}/index.html`);

  function localize() {
    const nodes = new Map<string, FakeNode>();
    const root = { lang: '' };
    vi.stubGlobal('document', {
      documentElement: root,
      // only the ids the page really has
      getElementById: (id: string) => (html.includes(`id="${id}"`) ? (nodes.get(id) ?? (nodes.set(id, fakeNode()), nodes.get(id)!)) : null),
    });
    localizePage();
    return { nodes, root };
  }

  it.each(['ru', 'en'] as const)('get their words and the document its language (%s)', (l) => {
    setLanguage(l);
    const { nodes, root } = localize();
    expect(root.lang).toBe(l);
    const buttons = [...html.matchAll(/<button id="([^"]+)"/g)].map((m) => m[1]!);
    expect(buttons.length).toBeGreaterThan(5);
    for (const id of buttons) {
      const b = nodes.get(id)!;
      expect(id === 'diag-close' ? b.title : b.textContent, id).toBeTruthy();
    }
    expect(nodes.get('hint')!.textContent).toBe(dictionaries[l].app.loading);
    expect(nodes.get('export-page')!.textContent).toBe(dictionaries[l].diag.exportPage);
    expect(nodes.get('diag-close')!.getAttribute('aria-label')).toBe(dictionaries[l].diag.close);
  });

  it('the product is Portulano: the tab, the home screen, the manifest', () => {
    const manifest = JSON.parse(readText(`${projectRoot()}/public/manifest.webmanifest`)) as { name: string; short_name: string };
    expect([manifest.name, manifest.short_name]).toEqual(['Portulano', 'Portulano']);
    expect(html).toContain('<title>Portulano</title>');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Portulano" />');
    expect(html).not.toContain('Whiteboard');
  });
});
