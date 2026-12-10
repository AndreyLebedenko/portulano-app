// The screen side of a show (app/showUi.ts) after "Показать" moved into "Меню": the menu of the show is a row of
// pictograms, and the button of the column is there during a show only. The control is the real one on the fakes
// of fakeShow.ts, the DOM is the fake of fakePanels.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { icon, type IconName } from '../src/app/icons';
import type { RelayClient } from '../src/app/relayClient';
import { ShowControl, type ShowPlatform } from '../src/app/showControl';
import { ShowStore } from '../src/app/showStore';
import { ShowUi } from '../src/app/showUi';
import { ShowButton } from '../src/app/snapshot';
import { fakeNode, shown, type FakeNode } from './helpers/fakePanels';
import { FakeEnv, OWNER_KEY, SHOW_ID, SHOW_SECRET, memoryMeta, settle } from './helpers/fakeShow';

let body: FakeNode;

beforeEach(() => {
  body = fakeNode();
  vi.stubGlobal('document', { createElement: () => fakeNode(), body });
  vi.stubGlobal('confirm', () => true);
});
afterEach(() => vi.unstubAllGlobals());

/** The app's wiring of a show, with the button of the column. */
function rig(o: { shareLink?: boolean; kv?: Map<string, unknown> } = {}) {
  const meta = memoryMeta(o.kv);
  const info = fakeNode();
  info.classList.add('hidden');
  const columnButton = fakeNode('Показать');
  const button = new ShowButton(columnButton as unknown as HTMLButtonElement, () => null, () => {}, () => {});
  button.setVisible(true); // a page is shown
  button.setLive(false);
  const ui = new ShowUi({
    info: info as unknown as HTMLButtonElement,
    forget: fakeNode() as unknown as HTMLButtonElement,
    toast: () => {},
    live: (v) => button.setLive(v),
    dialogClosed: () => {},
  });
  ui.askKey = async () => OWNER_KEY;
  const platform: ShowPlatform = { href: () => 'https://author.example/index.html', copy: async () => {}, shareLink: o.shareLink ? async () => {} : undefined };
  const control = new ShowControl({
    client: {
      createShow: async () => ({ id: SHOW_ID, secret: SHOW_SECRET, expiresAt: 100_000 }),
      sendFrame: async () => ({ n: 1, t: 0 }),
      listFrames: async () => ({ frames: [], ended: false }),
      endShow: async () => undefined,
    } as unknown as RelayClient,
    store: new ShowStore(async () => meta),
    ui,
    platform,
    capture: async () => null,
    shareFrame: async () => {},
    queueEnv: new FakeEnv(),
    wall: () => 0,
    tick: () => 0,
  });
  ui.bind(control);
  const menu = () => body.children.find((c) => c.id === 'show-menu');
  const row = () => menu()!.children.find((c) => c.className === 'show-actions')!;
  return { ui, control, columnButton, info, meta, menu, row };
}

const face = (b: FakeNode) => [b.title, b.getAttribute('aria-label'), b.innerHTML, b.textContent];
const pictograms = (list: [string, IconName][]) => list.map(([label, name]) => [label, label, icon(name), '']);

describe('the menu of the show', () => {
  it('without a show: one row of two pictograms, no lines above', () => {
    const r = rig();
    r.ui.openMenu();
    expect(r.menu()!.children).toEqual([r.row()]);
    expect(r.row().children.map(face)).toEqual(pictograms([['Начать показ', 'startShow'], ['Поделиться кадром', 'share']]));
    expect(r.row().children.map((b) => b.className)).toEqual(['icon', 'icon']);
  });

  it('during a show: the state and the link stay text, the actions are pictograms, "Завершить показ" stands out', async () => {
    const r = rig({ shareLink: true });
    await r.control.start();
    await settle();
    r.ui.openMenu();
    expect(r.menu()!.children.slice(0, -1).map((c) => [c.className, c.textContent])).toEqual([
      ['show-state', 'Показ идёт: 0 отправлено'],
      ['show-link', `https://author.example/view.html#${SHOW_ID}`],
    ]);
    expect(r.row().children.map(face)).toEqual(
      pictograms([['Скопировать ссылку', 'link'], ['Поделиться ссылкой', 'share'], ['QR-код', 'qr'], ['Завершить показ', 'endShow']]),
    );
    expect(r.row().children.map((b) => b.className)).toEqual(['icon', 'icon', 'icon', 'icon end']);
  });

  it('a tap on a pictogram closes the menu and does its action', async () => {
    const r = rig();
    const act = vi.spyOn(r.control, 'act');
    r.ui.openMenu();
    r.row().children[1]!.click();
    expect([r.menu(), act.mock.calls]).toEqual([undefined, [['shareFrame']]]);
    expect(body.children).toEqual([]); // the backdrop is gone too
  });

  it('is filled anew when the state of the show changes while it is open', async () => {
    const r = rig();
    await r.control.start(); // opens the menu itself
    await settle();
    r.ui.render({ ...r.control.view(), sent: 2 });
    expect(r.menu()!.children.filter((c) => c.className === 'show-actions')).toHaveLength(1);
    expect(r.row().children.map((b) => b.title)).toEqual(['Скопировать ссылку', 'QR-код', 'Завершить показ']);
  });
});

describe('the dialog of the owner key', () => {
  function open() {
    const ui = new ShowUi({
      info: fakeNode() as unknown as HTMLButtonElement,
      forget: fakeNode() as unknown as HTMLButtonElement,
      toast: () => {},
      live: () => {},
      dialogClosed: () => {},
    });
    const answer = ui.askKey(false);
    const box = body.children[1]!;
    const [, text, input, row] = box.children as [FakeNode, FakeNode, FakeNode & { value: string }, FakeNode];
    return { answer, box, text, input, row };
  }

  it('keeps the explanation; "Начать показ" (primary, submits) and "Отмена" are pictograms', () => {
    const r = open();
    expect(r.text.textContent).toContain('Вставьте ключ один раз');
    expect(r.row.children.map(face)).toEqual(pictograms([['Начать показ', 'startShow'], ['Отмена', 'close']]));
    expect(r.row.children.map((b) => [(b as FakeNode & { type: string }).type, b.className])).toEqual([['submit', 'icon primary'], ['button', 'icon']]);
  });

  it('"Отмена" gives no key; submitting the form gives the pasted one', async () => {
    const cancelled = open();
    cancelled.input.value = 'abc';
    cancelled.row.children[1]!.click();
    expect([await cancelled.answer, body.children]).toEqual([null, []]);
    const sent = open();
    sent.input.value = ' abc ';
    sent.box.fire('submit');
    expect(await sent.answer).toBe('abc');
  });
});

describe('the button "Показать" of the column', () => {
  it('is hidden without a show, appears when one starts and goes when it is ended', async () => {
    const r = rig();
    expect(shown(r.columnButton)).toBe(false);
    await r.control.start();
    await settle();
    expect(shown(r.columnButton)).toBe(true);
    await r.control.end();
    await settle();
    expect(shown(r.columnButton)).toBe(false);
  });

  it('is back after a restart with a show that is going on, not with one that is over', async () => {
    const show = { id: SHOW_ID, secret: SHOW_SECRET, sent: 0 };
    for (const [expiresAt, visible] of [[100_000, true], [-1, false]] as const) {
      const r = rig({ kv: new Map<string, unknown>([['show', { ...show, expiresAt }]]) });
      await r.control.restore();
      await settle();
      expect(shown(r.columnButton)).toBe(visible);
    }
  });
});
