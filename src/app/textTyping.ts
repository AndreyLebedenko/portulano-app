// Typing a word with the keyboard into the cursor of a text block (step 3.5, Р-5.4 author's
// decisions of 27.11.2026, М-13). The word being typed is a DRAFT (textObject.ts: shown in the
// flow at its place, not content). It becomes ONE step of the block's history when it is
// finished: space or Enter, closing the keyboard, a pen tap, leaving focus or the page, undo/redo
// (the callers of `finish`). The text of the draft comes from the keyboard field as a whole value
// (typingField.ts), so predictions, autocorrection and composition work the same as plain keys.
//
// Backspace on an empty draft goes to the flow: a selected word is deleted; a handwritten word
// before the cursor is deleted whole; a typed word before the cursor is reopened as a draft
// without its last letter. Everything done to that word until it is finished is one step (a
// replacement). One press is one visible effect: when the last letter of a reopened word goes, the
// deletion of the word is recorded at once (one step, no draft is left), and the next press acts on the
// word before the cursor. A word being typed right now (not in the history yet) just loses its letter.

import { deleteWord, insertWords, replaceWithWords, type FlowEdit } from '../model/edits';
import type { Command } from '../model/history';
import type { Page } from '../model/page';
import { typedWord } from '../model/textFlow';
import type { Draft, TextObject } from '../model/textObject';

/** What the typing needs from the text focus. */
export interface TypingContext {
  block(): TextObject | null;
  page(): Page;
  /** Gap of the cursor (committed flow). */
  cursor(): number;
  /** Selected word of the committed flow, or null. */
  selected(): number | null;
  /** The cursor goes to gap `index`, the selection goes. */
  moveTo(index: number): void;
  /** The handwritten pass still in the zone ends now (typing and a pass never mix). */
  endInk(): void;
  record(cmd: Command, obj: TextObject): void;
  toast(msg: string): void;
  ceilingText(): string;
  /** The draft or the flow changed: redraw, update the buttons, keep the cursor line in view. */
  changed(): void;
}

const grapheme: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** `text` without its last letter (a grapheme cluster: an emoji or a letter with a combining mark goes whole). */
export function dropLastLetter(text: string): string {
  const letters = grapheme ? Array.from(grapheme.segment(text), (g) => g.segment) : Array.from(text);
  letters.pop();
  return letters.join('');
}

export class Typing {
  private st: Draft | null = null;

  constructor(private readonly ctx: TypingContext) {}

  /** The word being typed, or null. */
  get draft(): Draft | null {
    return this.st;
  }

  /** Its text ('' when there is no draft). */
  get text(): string {
    return this.st?.text ?? '';
  }

  /**
   * The keyboard field now holds `raw`. Everything before the last whitespace in it is finished
   * words, in order (a space or Enter; two spaces in a row, or a space with no letters, do nothing);
   * what follows is the draft. While `composing` (an input method still building the text) the whole
   * value is the draft: it may hold spaces that are not word breaks yet.
   */
  set(raw: string, composing = false): void {
    const obj = this.ctx.block();
    if (!obj) return;
    if (obj.broken) {
      if (raw.trim() !== '') this.ctx.toast('Блок не прочитался и открыт только для просмотра');
      return;
    }
    if (composing) return this.setText(obj, raw);
    const parts = raw.split(/\s+/);
    const last = parts.pop() ?? '';
    for (const part of parts) {
      this.setText(obj, part);
      this.finish();
    }
    this.setText(obj, last);
    this.settle();
  }

  /** A reopened word with no letters left is deleted at once (one step): no hidden empty draft stays behind. */
  private settle(): void {
    if (this.st?.kind === 'reopen' && this.st.text === '') this.finish();
  }

  /**
   * Backspace with nothing left in the field: see the file header. A draft with no letters (nothing typed
   * yet) does not take the press: it acts on the selected word or on the word before the cursor.
   */
  backspace(): void {
    const obj = this.ctx.block();
    if (!obj || obj.broken) return;
    if (this.st) {
      if (this.st.text !== '') {
        this.setText(obj, dropLastLetter(this.st.text));
        return this.settle();
      }
      this.finish(); // an empty draft applies nothing
    }
    const sel = this.ctx.selected();
    const at = sel ?? this.ctx.cursor() - 1;
    if (at < 0) return; // the cursor is at the start of the block
    const prev = obj.items[at];
    if (!prev) return;
    if (sel === null && prev.type === 'text') {
      this.st = { kind: 'reopen', index: at, text: dropLastLetter(prev.text) };
      obj.setDraft(this.st);
      if (this.st.text === '') this.finish(); // a word of one letter: gone with its space, recorded as a deletion
      else this.ctx.changed();
      return;
    }
    const cmd = deleteWord(this.ctx.page(), obj, at); // the whole word: a selected one, or a handwritten one before the cursor
    if (cmd) {
      this.ctx.moveTo(at);
      this.ctx.record(cmd, obj);
    }
    this.ctx.changed();
  }

  /** Finishes the word now: it becomes one step of the history (see the file header). Nothing to finish: nothing happens. */
  finish(): void {
    const st = this.st;
    const obj = this.ctx.block();
    this.st = null;
    if (!st || !obj) return;
    obj.setDraft(null);
    if (obj.broken) return this.ctx.changed();
    const page = this.ctx.page();
    const old = obj.items[st.index];
    let cmd: FlowEdit | null = null;
    let cursor: number | null = null;
    let refused = false;
    if (st.kind === 'reopen') {
      if (old?.type !== 'text') return this.ctx.changed(); // the flow changed under the draft: nothing to apply
      cursor = st.index + 1;
      if (st.text === '') {
        cmd = deleteWord(page, obj, st.index);
        cursor = st.index;
        refused = !cmd;
      } else if (st.text !== old.text) {
        cmd = replaceWithWords(page, obj, st.index, [typedWord(st.text)]);
        refused = !cmd;
      }
    } else if (st.text !== '') {
      const word = [typedWord(st.text)];
      cmd = st.kind === 'replace' ? replaceWithWords(page, obj, st.index, word) : insertWords(page, obj, st.index, word);
      cursor = st.index + 1;
      refused = !cmd;
    }
    if (refused) {
      this.ctx.toast(`Слово «${st.text}» не вставлено: страница не больше ${this.ctx.ceilingText()}`);
    } else if (cursor !== null) {
      this.ctx.moveTo(cursor);
      if (cmd) this.ctx.record(cmd, obj);
    }
    this.ctx.changed();
  }

  /** Drops the draft without applying it (focus entered anew). */
  discard(): void {
    this.ctx.block()?.setDraft(null);
    this.st = null;
  }

  private begin(obj: TextObject): void {
    this.ctx.endInk();
    const sel = this.ctx.selected();
    this.st = sel !== null && sel < obj.items.length ? { kind: 'replace', index: sel, text: '' } : { kind: 'insert', index: Math.min(this.ctx.cursor(), obj.items.length), text: '' };
  }

  private setText(obj: TextObject, text: string): void {
    if (!this.st) {
      if (text === '') return;
      this.begin(obj);
    }
    if (this.st!.text === text) return;
    this.st = { ...this.st!, text };
    obj.setDraft(this.st);
    this.ctx.changed();
  }
}
