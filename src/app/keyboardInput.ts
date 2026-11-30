// The keyboard of a text block (step 3.5, М-13, Р-5.4 author's decisions of 27.11.2026): the one input
// element of the app, a hidden single-line field that holds the word being typed (typingField.ts reads
// its whole value). Two modes while a text block is in focus:
//
//  - external: the field has focus with inputmode="none" — no on-screen keyboard appears, but keys of
//    an external keyboard type into it, so they work without any button and the zone stays;
//  - soft: the "Клавиатура" button switches the field to inputmode="text" and focuses it inside the
//    tap, which raises the on-screen keyboard; the app hides the zone while it is open. The button
//    again, the system hide key (the field loses focus or the visual viewport grows back) or leaving
//    focus closes it: the word is finished and the mode goes back to external.
//
// What the field does NOT do: autocorrect, auto-capitalization and spell-check are off (see FIELD_ATTRS),
// it is 16 px and sits in the corner, so Safari neither zooms in nor scrolls the page to it.
// Needs a real iPad to verify (README).

import { FieldMirror, keyboardHeight, type TypingTarget } from './typingField';

/**
 * Attributes of the field. Autocorrect is off: the field holds a single word without context, so
 * a correction would replace what the author typed with a guess; auto-capitalization is off because
 * every word starts at the start of the (otherwise empty) field and would be capitalized. A predicted
 * word tapped on the QuickType bar still replaces the draft (the whole value is read).
 */
export const FIELD_ATTRS: Readonly<Record<string, string>> = {
  type: 'text',
  autocomplete: 'off',
  autocorrect: 'off',
  autocapitalize: 'off',
  spellcheck: 'false',
  enterkeyhint: 'enter',
  'aria-hidden': 'true',
  tabindex: '-1',
};

type Mode = 'off' | 'external' | 'soft';

/** Another field of the page has the focus (a dialog asked the author to type something). */
function isOtherInput(a: Element | null): boolean {
  return a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement;
}

export interface KeyboardHooks {
  target: TypingTarget;
  /** The on-screen keyboard opened (height in px), changed height, or closed (`open` false). */
  layout(open: boolean, height: number): void;
  /** Elements where a mouse press must not take the focus away from the field (the work area, the panel). */
  keepFocus: HTMLElement[];
}

/** A keyboard height above this means the on-screen keyboard is really up; below the second one it went away. */
const KB_UP_PX = 100;
const KB_GONE_PX = 50;

export class KeyboardController {
  private readonly el: HTMLInputElement;
  private readonly mirror: FieldMirror;
  private mode: Mode = 'off';
  /** The controller itself moves the focus (blur and focus again): a blur then is not a dismissal. */
  private busy = false;
  private sawKeyboard = false;

  constructor(
    private readonly hooks: KeyboardHooks,
    parent: HTMLElement = document.body,
  ) {
    const el = document.createElement('input');
    el.id = 'kbfield';
    for (const [k, v] of Object.entries(FIELD_ATTRS)) el.setAttribute(k, v);
    el.inputMode = 'none';
    parent.appendChild(el);
    this.el = el;
    this.mirror = new FieldMirror(el, hooks.target);
    const on = el.addEventListener.bind(el);
    on('input', (e) => this.mirror.input((e as InputEvent).isComposing || this.mirror.isComposing));
    on('compositionstart', () => this.mirror.compositionStart());
    on('compositionend', () => this.mirror.compositionEnd());
    on('beforeinput', (e) => {
      const t = (e as InputEvent).inputType;
      if (t.startsWith('history')) e.preventDefault(); // the browser's own undo would rewrite the word behind the model's back
      else if (t === 'insertLineBreak' || t === 'insertParagraph') {
        e.preventDefault();
        hooks.target.finishTyping();
        this.mirror.sync();
      }
    });
    on('keydown', (e) => {
      const k = e as KeyboardEvent;
      if (k.key === 'Enter' && !k.isComposing) {
        k.preventDefault();
        hooks.target.finishTyping(); // Enter = space: there are no paragraphs
        this.mirror.sync();
      } else if (k.key === 'Tab') k.preventDefault(); // the focus stays in the field
    });
    on('blur', () => this.blurred());
    for (const g of hooks.keepFocus) g.addEventListener('mousedown', (e) => this.mode !== 'off' && e.preventDefault());
    const vv = window.visualViewport;
    if (vv) for (const t of ['resize', 'scroll']) vv.addEventListener(t, () => this.viewportChanged());
  }

  /** The word being typed changed from the model's side: the field follows (see FieldMirror.sync). */
  sync(): void {
    this.mirror.sync();
  }

  /** Is `target` the hidden field of the keyboard (the keys that arrive from it are the typing of the block)? */
  owns(target: EventTarget | null | undefined): boolean {
    return target === this.el;
  }

  /** The on-screen keyboard is open. */
  get softOpen(): boolean {
    return this.mode === 'soft';
  }

  /** A text block came into focus: an external keyboard types at once (the field is focused without the on-screen keyboard). */
  enter(): void {
    if (this.mode !== 'off') return;
    this.mode = 'external';
    this.el.inputMode = 'none';
    this.mirror.sync();
    this.focusField();
  }

  /** Leaving the focus (or the page): the word is finished, the on-screen keyboard closes. */
  exit(): void {
    if (this.mode === 'off') return;
    const wasSoft = this.mode === 'soft';
    this.hooks.target.finishTyping();
    this.mode = 'off';
    this.busy = true;
    this.el.blur();
    this.busy = false;
    this.mirror.sync();
    if (wasSoft) this.hooks.layout(false, 0);
  }

  /** A dialog that had the focus is closed: an external keyboard types into the field again. */
  reclaim(): void {
    if (this.mode === 'external' && document.activeElement !== this.el) this.focusField();
  }

  /** The "Клавиатура" button. Must run inside the tap itself: iOS raises the keyboard only for a focus made there. */
  toggle(): void {
    if (this.mode === 'soft') this.closeSoft();
    else if (this.mode === 'external') this.openSoft();
  }

  private openSoft(): void {
    this.mode = 'soft';
    this.sawKeyboard = false;
    this.busy = true;
    this.el.inputMode = 'text';
    this.el.blur(); // a focused field does not raise the keyboard when its inputmode changes: focus it anew
    this.focusField();
    this.busy = false;
    this.hooks.layout(true, this.height());
  }

  private closeSoft(): void {
    this.hooks.target.finishTyping();
    this.mode = 'external';
    this.busy = true;
    this.el.inputMode = 'none';
    this.el.blur();
    this.focusField();
    this.busy = false;
    this.mirror.sync();
    this.hooks.layout(false, 0);
  }

  private focusField(): void {
    try {
      this.el.focus({ preventScroll: true });
    } catch {
      /* not focusable now (hidden page): keys will not arrive until it is */
    }
  }

  private height(): number {
    const vv = window.visualViewport;
    return vv ? keyboardHeight(window.innerHeight, vv.height, vv.offsetTop) : 0;
  }

  /** The field lost focus: with the on-screen keyboard open it means the system hide key; otherwise focus is taken back. */
  private blurred(): void {
    if (this.busy || this.mode === 'off') return;
    setTimeout(() => {
      if (this.mode === 'off' || document.activeElement === this.el) return;
      if (isOtherInput(document.activeElement)) return; // a dialog of the app (the owner key of the show) has the focus: leave it be, `reclaim` follows
      if (this.mode === 'soft') this.closeSoft();
      else this.focusField();
    }, 0);
  }

  private viewportChanged(): void {
    if (this.mode !== 'soft') return;
    const h = this.height();
    if (h > KB_UP_PX) this.sawKeyboard = true;
    else if (this.sawKeyboard && h < KB_GONE_PX) return this.closeSoft(); // hidden with the system key without a blur
    this.hooks.layout(true, h);
  }
}
