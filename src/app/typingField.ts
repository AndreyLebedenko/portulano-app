// The keyboard field and the typed word (step 3.5, М-13), without the DOM. The model never reads
// single keys: the hidden field holds the current word, and every change of its WHOLE value is
// read back. That is what lets predictions, autocorrection, a tapped suggestion that replaces the
// word, and an input method that builds the text (composition) all work like plain letters.
//
// The field always starts with one invisible character (the sentinel). Backspace in an empty
// field would otherwise produce no event on some keyboards; with the sentinel it deletes it, and
// "the sentinel is gone, there was no word" is the signal of Backspace on an empty draft.

/** Zero-width space: the invisible first character of the field's value. */
export const FIELD_SENTINEL = '​';

/** What the field talks to: the text focus. */
export interface TypingTarget {
  /** The word being typed ('' when none): the field mirrors it. */
  readonly typedText: string;
  /** The whole value of the field (without the sentinel); `composing`: an input method is still building it. */
  type(raw: string, composing?: boolean): void;
  /** Backspace with nothing in the field. */
  typeBackspace(): void;
  /** Enter: the word is finished. */
  finishTyping(): void;
}

/** The part of an input element the mirror needs. */
export interface FieldLike {
  value: string;
}

/** Height the on-screen keyboard takes at the bottom of the layout viewport, px (0: none, or it floats). */
export function keyboardHeight(layoutHeight: number, visualHeight: number, visualOffsetTop: number): number {
  return Math.max(0, Math.round(layoutHeight - visualHeight - visualOffsetTop));
}

export class FieldMirror {
  private composing = false;
  /** An input event is being read: the model is half-way through the new value, the field must not be rewritten yet. */
  private reading = false;

  constructor(
    private readonly field: FieldLike,
    private readonly target: TypingTarget,
  ) {}

  get isComposing(): boolean {
    return this.composing;
  }

  /**
   * Puts the sentinel and the word being typed into the field (not while an input method is building the
   * text). The app calls it whenever the word changes from the model's side (a pen tap, undo, leaving
   * the focus finish it), or the next letters would be added to the old word.
   */
  sync(): void {
    if (this.composing || this.reading) return;
    const v = FIELD_SENTINEL + this.target.typedText;
    if (this.field.value !== v) this.field.value = v;
  }

  /** An `input` event: the value changed as a whole. */
  input(composing: boolean = this.composing): void {
    const had = this.target.typedText;
    const v = this.field.value;
    this.reading = true;
    try {
      if (v === '' && had === '' && !composing) this.target.typeBackspace();
      else this.target.type(v.split(FIELD_SENTINEL).join(''), composing);
    } finally {
      this.reading = false;
    }
    this.sync();
  }

  compositionStart(): void {
    this.composing = true;
  }

  /** The input method delivered its text: read it as a whole (spaces in it now end words). */
  compositionEnd(): void {
    this.composing = false;
    this.input(false);
  }
}
