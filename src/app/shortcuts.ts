// The keys of an external keyboard that the app takes, in one place: none of them while a dialog is open (its
// keys are its own), else Cmd/Ctrl + A for the lasso ("Выделить всё", step 10.4) and Cmd/Ctrl + C, X, V, D for
// the clipboard (clipboardController.ts). No DOM: what the app knows comes through ShortcutHost.

import { commandOfKey, isField, type KeyLike } from './clipboardController';

export interface ShortcutHost {
  /** Is a dialog or a menu over the page open? */
  dialogOpen(): boolean;
  /** Is `target` the hidden field of the keyboard of the text block? */
  isTypingField(target: EventTarget | null | undefined): boolean;
  /** Is the lasso the tool (on the page or in canvas focus)? */
  lassoOn(): boolean;
  selectAll(): void;
  /** The keys of the clipboard. */
  clipboard(e: KeyLike): void;
}

/**
 * Cmd/Ctrl + A: "Выделить всё" while the lasso is the tool. A field keeps its own keys, and so does everything
 * while the lasso is not on (text focus too). True when the key was taken (the browser's own "select all" is then
 * stopped).
 */
export function selectAllKey(e: KeyLike, host: Pick<ShortcutHost, 'lassoOn' | 'selectAll'>): boolean {
  if (e.isComposing || e.altKey || e.shiftKey || e.metaKey === e.ctrlKey || e.key.toLowerCase() !== 'a') return false;
  if (isField(e.target) || !host.lassoOn()) return false;
  e.preventDefault();
  if (!e.repeat) host.selectAll();
  return true;
}

/** A keydown event of the document. */
export function shortcutKey(e: KeyLike, host: ShortcutHost): void {
  if (host.dialogOpen()) {
    // The keyboard field of a text block keeps the focus under a menu: the browser's own paste must not reach it (10.3).
    if (host.isTypingField(e.target) && commandOfKey(e)) e.preventDefault();
    return;
  }
  if (!selectAllKey(e, host)) host.clipboard(e);
}
