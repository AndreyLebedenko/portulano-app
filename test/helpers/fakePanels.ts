// A fake of the DOM good enough for the tool panels (app/toolbars.ts), and the panels wired to it.
// Buttons are looked for by their title: their face is a pictogram.

import { vi } from 'vitest';
import { Toolbars, initialTools, type ToolbarElements } from '../../src/app/toolbars';

export interface FakeNode {
  title: string;
  className: string;
  innerHTML: string;
  textContent: string;
  disabled: boolean;
  style: Record<string, string>;
  rect: { height: number; top: number; width: number; left: number };
  children: FakeNode[];
  parent: FakeNode | null;
  classList: { add(c: string): void; toggle(c: string, f?: boolean): void; contains(c: string): boolean };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(type: string, f: Listener): void;
  fire(type: string): void;
  click(): void;
  /** As in the DOM, a node that already has a parent moves. */
  appendChild(c: FakeNode): FakeNode;
  getBoundingClientRect(): FakeNode['rect'];
}

type Listener = (e: { preventDefault(): void }) => void;

export function fakeNode(title = ''): FakeNode {
  const cls = new Set<string>();
  const on = new Map<string, Listener>();
  const attrs = new Map<string, string>();
  const node: FakeNode = {
    title,
    innerHTML: '',
    textContent: '',
    disabled: false,
    style: {},
    rect: { height: 0, top: 0, width: 0, left: 0 },
    children: [],
    parent: null,
    get className(): string {
      return [...cls].join(' ');
    },
    set className(v: string) {
      cls.clear();
      for (const c of v.split(' ')) if (c) cls.add(c);
    },
    classList: {
      add: (c: string) => void cls.add(c),
      toggle: (c: string, f?: boolean) => void ((f ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)),
      contains: (c: string) => cls.has(c),
    },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener(type: string, f: Listener) {
      on.set(type, f);
    },
    fire(type: string) {
      on.get(type)?.({ preventDefault() {} });
    },
    click() {
      node.fire('click');
    },
    appendChild(c: FakeNode) {
      if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c), 1);
      c.parent = node;
      node.children.push(c);
      return c;
    },
    getBoundingClientRect: () => node.rect,
  };
  return node;
}

export const shown = (n: FakeNode) => !n.classList.contains('hidden');

/** The button of `bar` with the title `label`. */
export const by = (bar: FakeNode, label: string) => bar.children.find((c) => c.title === label)!;

export const titles = (bar: FakeNode) => bar.children.map((c) => c.title);
export const shownTitles = (bar: FakeNode) => bar.children.filter(shown).map((c) => c.title);

/** The panels on fake elements; `calls` lists the actions in the order of the taps, `changes` counts the changes of tools. */
export function panelsRig() {
  vi.stubGlobal('document', { createElement: () => fakeNode() });
  const els = {
    column: fakeNode(),
    show: fakeNode('Показать'),
    penbar: fakeNode(),
    pagebar: fakeNode(),
    textbar: fakeNode(),
    stylebar: fakeNode(),
    menu: fakeNode(),
    backdrop: fakeNode(),
  };
  // as in index.html: hidden until asked for
  for (const e of [els.stylebar, els.menu, els.backdrop]) e.classList.add('hidden');
  const calls: string[] = [];
  const act = (name: string) => () => void calls.push(name);
  const tools = initialTools();
  const state = { changes: 0 };
  const bars = new Toolbars(tools, els as unknown as ToolbarElements, () => void state.changes++, {
    undo: act('undo'),
    redo: act('redo'),
    deleteWord: act('delete'),
    copy: act('copy'),
    cut: act('cut'),
    duplicate: act('duplicate'),
    keyboard: act('keyboard'),
    selectAll: act('selectAll'),
    paste: act('paste'),
    exit: act('exit'),
    diagnostics: act('diagnostics'),
  });
  return { ...els, bars, tools, calls, state };
}
