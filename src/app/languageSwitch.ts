// Picking the other language in "Меню" (Р-4.6): the app restarts with it, which is the simplest way to put
// every word anew. Nothing may be lost on the way, so before the choice is stored and the page reloaded:
//  - the show must be able to come back: no frame in the queue (it lives in memory) and the show on the device;
//  - what is being written becomes content (the pen gesture, the word of the zone, the word being typed);
//  - the pages must be on the device.
// Otherwise the language stays, a toast says why, and the work goes on. While this runs the app takes no pen and
// no keys (`active`). The undo history, the focus, the tool and the camera do not survive the restart.

import { t, type Lang } from '../i18n';

export interface SwitchHost {
  /** May the app restart now at all: the page is loaded and nothing long is running. */
  ready(): boolean;
  /** The show (showControl.settle). */
  settleShow(): Promise<'saved' | 'busy' | 'unsaved'>;
  /** Ends what is being written; false when something was refused (its toast is on the screen). */
  finishWriting(): boolean;
  /** Writes the pending edits of the pages; false when something is not on the device. */
  save(): Promise<boolean>;
  /** Back to work after a switch that did not happen. */
  resume(): void;
  /** Keeps the choice on the device; false when it could not be written. */
  store(l: Lang): boolean;
  reload(): void;
  toast(message: string): void;
}

export class LanguageSwitch {
  private running = false;

  constructor(private readonly host: SwitchHost) {}

  /** A switch is under way: from here to the restart nothing is to be changed. */
  get active(): boolean {
    return this.running;
  }

  async switchTo(l: Lang): Promise<void> {
    if (this.running) return;
    const h = this.host;
    if (!h.ready()) return h.toast(t.language.loading);
    this.running = true;
    let restarting = false;
    try {
      const show = await h.settleShow();
      if (show !== 'saved') return h.toast(show === 'busy' ? t.language.showBusy : t.language.showNotSaved);
      if (!h.finishWriting()) return;
      if (!(await h.save())) return h.toast(t.language.notSaved);
      if (!h.store(l)) return h.toast(t.language.notStored);
      restarting = true;
      h.reload();
    } finally {
      if (!restarting) {
        this.running = false;
        h.resume();
      }
    }
  }
}
