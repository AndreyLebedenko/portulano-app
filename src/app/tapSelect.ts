// A finger tap on the page: what it does to the page tool and the selection of "Выбор". Outside focus, with any
// page tool, a tap on a block picks "Выбор" and selects the block; the tool the author had before is remembered,
// and a tap on empty space brings it back. When "Выбор" was picked by a button or by the program (after a paste,
// "В новый canvas"), a tap on empty space only takes the selection off. A double-tap on a block enters focus and
// leaves the tool and the memory as they were before its first tap, which has already acted (no delay).
// Every change of the page tool goes through here or is reported here (`userChose`). No DOM.

import { DOUBLE_TAP_MS } from '../input/doubleTap';
import type { InputEvent, ScreenPos } from '../input/types';
import type { Block, Page } from '../model/page';
import { toWorld, type Camera } from '../view/camera';
import type { LassoTool } from './lassoTool';
import type { SelectTool } from './selectTool';
import type { PageTool, ToolState } from './toolbars';

export interface TapSelectHost {
  readonly tools: Pick<ToolState, 'pageTool'>;
  readonly select: Pick<SelectTool, 'select' | 'clear' | 'holdBar'>;
  readonly lasso: Pick<LassoTool, 'clear'>;
  readonly page: Page | null;
  readonly pageCam: Camera;
  /** A block is in focus (canvas or text): a tap does nothing there. */
  readonly inFocus: boolean;
  enterFocus(block: Block): void;
  /** The tool or the selection may have changed. */
  changed(): void;
}

interface State {
  tool: PageTool;
  previous: PageTool | null;
}

export class TapSelect {
  /** The tool to return to: set only while "Выбор" is on because of a finger tap. */
  private previous: PageTool | null = null;
  /** As it was before the last tap: a double-tap takes that tap back. */
  private beforeTap: State | null = null;

  constructor(private readonly host: TapSelectHost) {}

  /** The taps of the input stream. False for a double-tap that did not enter a block (text focus may leave on it). */
  input(e: Extract<InputEvent, { type: 'tap' | 'doubleTap' }>): boolean {
    if (e.type === 'doubleTap') return this.doubleTap(e);
    this.tap(e);
    return true;
  }

  /** The author picked a tool with a button (the arrow again too). The tools of canvas focus are not the page's. */
  userChose(): void {
    if (!this.host.inFocus) this.forget();
  }

  /** The program switches the page tool (a paste, "В новый canvas"); the same tool again changes nothing. */
  switchTo(tool: PageTool): void {
    if (tool !== this.host.tools.pageTool) this.forget();
    this.setTool(tool);
  }

  private forget(): void {
    this.previous = null;
    this.beforeTap = null;
  }

  /** Switches the page tool; the selection of another tool goes. */
  private setTool(tool: PageTool): void {
    const h = this.host;
    h.tools.pageTool = tool;
    if (tool !== 'select') h.select.clear();
    if (tool !== 'lasso') h.lasso.clear();
  }

  private hit(p: ScreenPos): Block | undefined {
    return this.host.page?.hit(toWorld(this.host.pageCam, p));
  }

  private tap(p: ScreenPos): void {
    this.beforeTap = null;
    const h = this.host;
    if (h.inFocus) return;
    const tool = h.tools.pageTool;
    this.beforeTap = { tool, previous: this.previous };
    const block = this.hit(p);
    if (block) {
      if (tool !== 'select') {
        this.previous = tool;
        this.setTool('select');
      }
      h.select.select(block);
      // The panel of the selection may appear under the finger: the second tap of a double-tap must still reach the block.
      h.select.holdBar(DOUBLE_TAP_MS);
    } else {
      h.select.select(null);
      if (this.previous !== null) {
        this.setTool(this.previous);
        this.previous = null;
      }
    }
    h.changed();
  }

  private doubleTap(p: ScreenPos): boolean {
    const h = this.host;
    if (h.inFocus) return false;
    const block = this.hit(p);
    if (!block) {
      this.tap(p); // off every block it is just one more tap
      return false;
    }
    const before = this.beforeTap;
    this.beforeTap = null;
    if (before) {
      this.previous = before.previous;
      this.setTool(before.tool);
    }
    h.enterFocus(block);
    return true;
  }
}
