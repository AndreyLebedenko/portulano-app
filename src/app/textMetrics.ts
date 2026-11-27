// Width of a typed word (step 3.5): the real metric of the font, measured with canvas. The model
// stays pure: it gets this function injected (Page / TextObject `measure`), tests inject their own.
// The width depends only on the text and the font (TEXT_FONT_SIZE, TEXT_FONT_FAMILY), never on the
// page or its scale, so it is the same before saving and after loading on one device.

import { TEXT_FONT_SIZE, approxTextWidth, typedFont, type MeasureText } from '../model/textFlow';

const CACHE_LIMIT = 4096;
const cache = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null | undefined;

function context(): CanvasRenderingContext2D | null {
  if (ctx === undefined) {
    try {
      ctx = document.createElement('canvas').getContext('2d');
      if (ctx) ctx.font = typedFont(TEXT_FONT_SIZE);
    } catch {
      ctx = null;
    }
  }
  return ctx;
}

/** `measureText` at TEXT_FONT_SIZE, page units; the rough estimate where no canvas exists. */
export const measureTyped: MeasureText = (text) => {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  const c = context();
  let w: number;
  if (c) {
    c.font = typedFont(TEXT_FONT_SIZE);
    w = c.measureText(text).width;
  } else {
    w = approxTextWidth(text);
  }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(text, w);
  return w;
};
