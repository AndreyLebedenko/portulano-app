// Cursor and word hit in a text block's flow (Р-5.4, author's decisions, step 3.2).
// Pure functions over the layout (textFlow.ts) in BLOCK coordinates: x from the
// block's left edge, y from its top, page units.
//
// The cursor is a gap index: 0 — before the first word, N — after the last one.
// Where a gap is drawn: between two words of one line — in the middle of the space
// between them; after the last word of a line (or of the flow) — half a space past
// the word; before the first word of a line — half a padding before it. A gap at a
// wrap (the word before it ends a line, the word after it starts the next) has two
// places, so the cursor carries `lineStart`: true — at the start of the next line,
// false — at the end of the previous one. A tap decides it (the cursor appears on
// the line that was tapped); an inserted word puts the cursor after itself (false).

import type { Rect, Vec } from '../view/camera';
import { LINE_HEIGHT, SPACE_WIDTH, TEXT_PAD_X, type FlowLayout } from './textFlow';

export interface Cursor {
  /** Gap index, 0…N. */
  index: number;
  /** Only matters at a wrap: draw at the start of the next line instead of the end of the previous one. */
  lineStart: boolean;
}

export type TapTarget = { kind: 'gap'; index: number; lineStart: boolean } | { kind: 'word'; index: number };

/**
 * What a tap at `p` (block coordinates) hits: the word itself (its rectangle: width ×
 * line height) → select it; otherwise the nearest gap — between two words of the line,
 * before its first word, after its last word. A line below the last one means the end
 * of the flow, above the first one — the first line. An empty flow has one gap, 0.
 */
export function tapTarget(layout: FlowLayout, widths: readonly number[], p: Vec): TapTarget {
  const n = widths.length;
  if (n === 0) return { kind: 'gap', index: 0, lineStart: false };
  const line = Math.max(0, Math.floor(p.y / LINE_HEIGHT));
  if (line >= layout.lines) return { kind: 'gap', index: n, lineStart: false };
  let first = -1;
  for (let i = 0; i < n; i++) {
    const w = layout.placed[i]!;
    if (w.line !== line) {
      if (first >= 0) break;
      continue;
    }
    if (first < 0) first = i;
    if (p.x < w.x) return { kind: 'gap', index: i, lineStart: i === first && i > 0 };
    if (p.x < w.x + widths[i]!) return { kind: 'word', index: i };
  }
  // Right of the last word of the line (a line always has a word: lines are counted from the words).
  let last = first;
  while (last + 1 < n && layout.placed[last + 1]!.line === line) last++;
  return { kind: 'gap', index: last + 1, lineStart: false };
}

/** Right edge of the widest-reaching word in block coordinates (a word wider than the block runs past it). */
export function flowRight(layout: FlowLayout, widths: readonly number[]): number {
  let r = 0;
  layout.placed.forEach((p, i) => (r = Math.max(r, p.x + widths[i]!)));
  return r;
}

/** Rectangle of word `index` in block coordinates: its width × the line height. */
export function wordRect(layout: FlowLayout, widths: readonly number[], index: number): Rect {
  const p = layout.placed[index]!;
  return { x: p.x, y: p.line * LINE_HEIGHT, w: widths[index]!, h: LINE_HEIGHT };
}

/** Is word `index` the first one on its line (and not the first of the flow)? */
export function startsWrappedLine(layout: FlowLayout, index: number): boolean {
  const p = layout.placed;
  return index > 0 && index < p.length && p[index]!.line > p[index - 1]!.line;
}

/** Where the cursor is drawn: x in block coordinates, line index. See the file header. */
export function cursorSpot(layout: FlowLayout, widths: readonly number[], c: Cursor): { x: number; line: number } {
  const n = widths.length;
  const index = Math.max(0, Math.min(c.index, n));
  if (n === 0) return { x: TEXT_PAD_X / 2, line: 0 };
  if (index === 0 || (c.lineStart && startsWrappedLine(layout, index))) {
    const w = layout.placed[index]!;
    return { x: w.x - TEXT_PAD_X / 2, line: w.line };
  }
  const prev = layout.placed[index - 1]!;
  return { x: prev.x + widths[index - 1]! + SPACE_WIDTH / 2, line: prev.line };
}
