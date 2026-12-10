// A fake of the DOM good enough for the tool panels (app/toolbars.ts) and the show menu (app/showUi.ts), and the
// panels wired to it. Buttons are looked for by their title (their face is a pictogram), also inside the groups of a panel.

import { vi } from 'vitest';
import { Toolbars, initialTools, type ToolbarElements } from '../../src/app/toolbars';

export interface FakeNode {
  title: string;
  id: string;
  className: string;
  innerHTML: string;
  textContent: string;
  disabled: boolean;
  style: Record<string, string>;
  rect: { height: number; top: number; width: number; left: number };
  children: FakeNode[];
  parent: FakeNode | null;
  classList: { add(c: string): void; remove(...c: string[]): void; toggle(c: string, f?: boolean): void; contains(c: string): boolean };
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(type: string, f: Listener): void;
  /** `init`: the fields of the event (pointerId, clientX, key…). */
  fire(type: string, init?: Record<string, unknown>): void;
  click(): void;
  /** As in the DOM, a node that already has a parent moves. */
  appendChild(c: FakeNode): FakeNode;
  append(...c: FakeNode[]): void;
  after(c: FakeNode): void;
  remove(): void;
  focus(): void;
  removeAttribute(k: string): void;
  getBoundingClientRect(): FakeNode['rect'];
}

type Listener = (e: { preventDefault(): void; [field: string]: unknown }) => void;

export function fakeNode(title = ''): FakeNode {
  const cls = new Set<string>();
  const on = new Map<string, Listener>();
  const attrs = new Map<string, string>();
  let text = '';
  const node: FakeNode = {
    title,
    id: '',
    innerHTML: '',
    // as in the DOM, setting the text takes the children out
    get textContent(): string {
      return text;
    },
    set textContent(v: string) {
      text = v;
      for (const c of node.children.splice(0)) c.parent = null;
    },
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
      remove: (...c: string[]) => c.forEach((x) => cls.delete(x)),
      toggle: (c: string, f?: boolean) => void ((f ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)),
      contains: (c: string) => cls.has(c),
    },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener(type: string, f: Listener) {
      on.set(type, f);
    },
    fire(type: string, init: Record<string, unknown> = {}) {
      on.get(type)?.({ preventDefault() {}, ...init });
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
    append: (...c: FakeNode[]) => c.forEach((x) => node.appendChild(x)),
    after(c: FakeNode) {
      const siblings = node.parent!.children;
      c.parent = node.parent;
      siblings.splice(siblings.indexOf(node) + 1, 0, c);
    },
    focus() {},
    removeAttribute: (k: string) => void attrs.delete(k),
    remove() {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = null;
    },
    getBoundingClientRect: () => node.rect,
  };
  return node;
}

export const shown = (n: FakeNode) => !n.classList.contains('hidden');

/** The buttons of `bar` in the order they stand, those of its groups included. */
export const buttons = (bar: FakeNode): FakeNode[] => bar.children.flatMap((c) => (c.children.length > 0 ? buttons(c) : [c]));

/** The button of `bar` with the title `label`. */
export const by = (bar: FakeNode, label: string) => buttons(bar).find((c) => c.title === label)!;

export const titles = (bar: FakeNode) => buttons(bar).map((c) => c.title);
export const shownTitles = (bar: FakeNode) => buttons(bar).filter(shown).map((c) => c.title);

/** The panels on fake elements; `calls` lists the actions in the order of the taps, `changes` counts the changes of tools. */
export function panelsRig(changed: () => void = () => {}) {
  vi.stubGlobal('document', { createElement: () => fakeNode() });
  const els = {
    column: fakeNode(),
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
  const bars = new Toolbars(tools, els as unknown as ToolbarElements, () => (state.changes++, changed()), {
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
    show: act('show'),
    language: act('language'),
  });
  return { ...els, bars, tools, calls, state };
}
