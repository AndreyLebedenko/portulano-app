// Undo/redo (Р-6.10, М-6). History lives in session memory only and is never
// saved. Scopes: the page (blocks and annotations), every canvas (its strokes,
// edited in focus) and every text block (its flow, edited in focus). An action is
// recorded AFTER it was applied to the model; undo/redo are ordinary model edits
// (updatedAt, contentHash, saving).

import type { Stroke } from '../ink/stroke';

/** Steps kept per scope. */
export const HISTORY_DEPTH = 100;

export interface Command {
  /** What the command edits: an object id or ANNOTATIONS_KEY (for saving and redraw). */
  readonly target: string;
  /** A command that edits several objects lists them all (`target` is the first); saving and redraw take them from here. */
  readonly targets?: readonly string[];
  undo(): void;
  redo(): void;
}

export class History<C extends Command = Command> {
  private done: C[] = [];
  private undone: C[] = [];

  constructor(readonly depth = HISTORY_DEPTH) {}

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  /** Steps that can be undone / redone (for tests and diagnostics). */
  get sizes(): { undo: number; redo: number } {
    return { undo: this.done.length, redo: this.undone.length };
  }

  /** Records an applied action; drops the redo tail and the oldest step past the depth. */
  push(c: C): void {
    this.done.push(c);
    if (this.done.length > this.depth) this.done.splice(0, this.done.length - this.depth);
    this.undone = [];
  }

  undo(): C | null {
    const c = this.done.pop();
    if (!c) return null;
    c.undo();
    this.undone.push(c);
    return c;
  }

  redo(): C | null {
    const c = this.undone.pop();
    if (!c) return null;
    c.redo();
    this.done.push(c);
    return c;
  }

  /** All recorded commands (undo stack then redo stack). */
  all(): readonly C[] {
    return [...this.done, ...this.undone];
  }

  clear(): void {
    this.done = [];
    this.undone = [];
  }
}

/**
 * What the history of a canvas holds: an edit of its content that follows a resize of the block
 * (`remap` rewrites the strokes it keeps). A stroke-list edit, and a paste of canvas items (clipboard, step 10.2).
 */
export interface CanvasEdit extends Command {
  remap(f: (s: Stroke) => Stroke): void;
}

/** Anything whose content is a replaceable stroke list (canvas, annotation layer). */
export interface StrokeLayer {
  readonly strokes: readonly Stroke[];
  setStrokes(strokes: readonly Stroke[]): void;
}

/**
 * A stroke-list edit: add, erase (one touch), lasso move or delete. Undo restores
 * the exact list before the edit, redo the exact list after it. `remap` rewrites
 * both lists stroke by stroke (when a block resize shifts the canvas content, its
 * canvas history must follow, or undo would put strokes back at old coordinates).
 */
export class StrokesEdit implements CanvasEdit {
  constructor(
    readonly target: string,
    private readonly layer: StrokeLayer,
    private before: readonly Stroke[],
    private after: readonly Stroke[],
  ) {}

  undo(): void {
    this.layer.setStrokes(this.before);
  }

  redo(): void {
    this.layer.setStrokes(this.after);
  }

  remap(f: (s: Stroke) => Stroke): void {
    this.before = this.before.map(f);
    this.after = this.after.map(f);
  }
}

/** Page history plus one history per canvas and per text block. */
export class Histories {
  readonly page = new History();
  private readonly canvases = new Map<string, History<CanvasEdit>>();
  private readonly texts = new Map<string, History>();

  constructor(private readonly depth = HISTORY_DEPTH) {}

  canvas(id: string): History<CanvasEdit> {
    let h = this.canvases.get(id);
    if (!h) {
      h = new History<CanvasEdit>(this.depth);
      this.canvases.set(id, h);
    }
    return h;
  }

  /** Existing canvas history (no creation). */
  peekCanvas(id: string): History<CanvasEdit> | undefined {
    return this.canvases.get(id);
  }

  /** History of a block in focus: its canvas history or its text history (created on demand). */
  of(block: { id: string; kind: string }): History {
    if (block.kind !== 'text') return this.canvas(block.id);
    let h = this.texts.get(block.id);
    if (!h) {
      h = new History(this.depth);
      this.texts.set(block.id, h);
    }
    return h;
  }

  /** Existing history of a block (no creation). */
  peek(block: { id: string; kind: string }): History | undefined {
    return block.kind === 'text' ? this.texts.get(block.id) : this.canvases.get(block.id);
  }

  clear(): void {
    this.page.clear();
    this.canvases.clear();
    this.texts.clear();
  }
}
