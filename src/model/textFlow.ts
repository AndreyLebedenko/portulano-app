// Flow of a rich-text block (Р-6.3, М-11): a sequence of words — InkGlyph
// (handwritten word normalized to the line height, Р-5.4) and Text (typed word,
// step 3.5). The layout (which word goes on which line) is derived and never
// stored. Pure: the width of a typed word comes from an injected measure function
// (the app measures with canvas, tests with a deterministic one).
//
// Glyph coordinates: x = 0 is the left edge of the word's ink, y = 0 is its
// baseline (y grows downwards, so the body of the word has y < 0), page units
// at the app line height (one for the whole app in version 1).

import type { Stroke } from '../ink/stroke';

/** Distance between ruled lines, page units (one for the whole app, Р-5.4 author's decisions). */
export const LINE_HEIGHT = 48;
/** Baseline of a line, measured from the line top, page units. */
export const BASELINE = 36;
/** Height of the main body of a word (x-height) after normalization, page units. */
export const X_HEIGHT = 17;
/** Space inserted automatically between two words, page units. */
export const SPACE_WIDTH = 14;
/** Left and right padding inside the block, page units. */
export const TEXT_PAD_X = 8;
/** Width of a new text block, page units. */
export const NEW_TEXT_W = 480;
/**
 * Font size of a typed word, page units. Chosen so that the x-height of the font (about
 * 0.52 em for the system sans-serif fonts) is X_HEIGHT, the body height of a handwritten
 * word on the same baseline: 32 × 0.52 ≈ 16.6 against 17. Capitals and ascenders (≈ 0.72 em
 * = 23) stay far below the line top (BASELINE = 36), descenders (≈ 0.2 em = 6.5) above its bottom (12).
 */
export const TEXT_FONT_SIZE = 32;
/** Font family of typed words: the system font of the device (the same one the UI uses). */
export const TEXT_FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** CSS font of a typed word at `size` px. */
export function typedFont(size: number = TEXT_FONT_SIZE): string {
  return `${size}px ${TEXT_FONT_FAMILY}`;
}

/** Width of a text in page units at TEXT_FONT_SIZE (injected: depends on the font, not on the platform's canvas). */
export type MeasureText = (text: string) => number;

/** Handwritten word: strokes in glyph coordinates (see the file header). */
export interface InkGlyph {
  readonly type: 'ink';
  readonly strokes: readonly Stroke[];
  /** Advance width, page units (the ink's horizontal extent). */
  readonly width: number;
}

/** Typed word (step 3.5). */
export interface TextWord {
  readonly type: 'text';
  readonly text: string;
}

export type FlowItem = InkGlyph | TextWord;

export function typedWord(text: string): TextWord {
  return { type: 'text', text };
}

/** Rough width, used only when no measure is injected (tests of the layout of ink words, a fallback). */
export function approxTextWidth(text: string): number {
  return text.length * TEXT_FONT_SIZE * 0.55;
}

export function itemWidth(it: FlowItem, measure: MeasureText = approxTextWidth): number {
  return it.type === 'ink' ? it.width : measure(it.text);
}

export interface Placed {
  /** Left edge of the word in block coordinates, page units. */
  x: number;
  /** Line index, 0-based. */
  line: number;
}

export interface FlowLayout {
  placed: Placed[];
  /** Number of lines, at least 1 (an empty block has one empty line). */
  lines: number;
}

/**
 * Word wrap (М-11, author's decisions): words left to right separated by
 * SPACE_WIDTH; a line breaks only between words, when the next word would cross
 * the right padding. A word wider than the block is never split: it starts a line
 * of its own and runs past the right edge.
 */
export function layoutFlow(widths: readonly number[], blockW: number): FlowLayout {
  const right = blockW - TEXT_PAD_X;
  const placed: Placed[] = [];
  let line = 0;
  let x = TEXT_PAD_X;
  let lineHasWord = false;
  for (const w of widths) {
    if (lineHasWord) {
      const nx = x + SPACE_WIDTH;
      if (nx + w > right) {
        line++;
        x = TEXT_PAD_X;
      } else {
        x = nx;
      }
    }
    placed.push({ x, line });
    x += w;
    lineHasWord = true;
  }
  return { placed, lines: line + 1 };
}

/** Block height for a number of lines: lines × LINE_HEIGHT, at least one line. */
export function heightForLines(lines: number): number {
  return Math.max(1, lines) * LINE_HEIGHT;
}

/** Baseline of line `line` in block coordinates. */
export function baselineY(line: number): number {
  return line * LINE_HEIGHT + BASELINE;
}
