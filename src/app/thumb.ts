// thumb.png of a .wbpage (Р-2.1): the whole page, longest side THUMB_MAX_SIDE px.
// Derived data: strokes are drawn as plain polylines (no outlines — cheap even for
// the К-5 page, and invisible at this size).

import { THUMB_MAX_SIDE } from '../format/wbpage';
import { colorToCss, type Stroke } from '../ink/stroke';
import { CANVAS_BG, FRAME_COLOR } from '../model/canvasObject';
import type { Page } from '../model/page';
import { TEXT_FONT_SIZE, typedFont } from '../model/textFlow';
import type { Camera } from '../view/camera';

function drawPolylines(ctx: CanvasRenderingContext2D, strokes: readonly Stroke[], cam: Camera): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of strokes) {
    ctx.strokeStyle = colorToCss(s.color);
    ctx.lineWidth = Math.max(0.5, s.width * cam.scale);
    ctx.beginPath();
    const p0 = s.points[0]!;
    ctx.moveTo(p0.x * cam.scale + cam.x, p0.y * cam.scale + cam.y);
    for (const p of s.points) ctx.lineTo(p.x * cam.scale + cam.x, p.y * cam.scale + cam.y);
    ctx.stroke();
  }
}

/** PNG bytes of the page preview; undefined if the browser cannot produce one. */
export async function renderThumb(page: Page, maxSide = THUMB_MAX_SIDE): Promise<Uint8Array | undefined> {
  const b = page.bounds;
  const scale = Math.min(maxSide / b.w, maxSide / b.h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(b.w * scale));
  canvas.height = Math.max(1, Math.round(b.h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.fillStyle = '#e9ecf1';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const o of page.live) {
    const x = (o.bounds.x - b.x) * scale;
    const y = (o.bounds.y - b.y) * scale;
    const w = o.bounds.w * scale;
    const h = o.bounds.h * scale;
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(x, y, w, h);
    if (o.kind === 'text') {
      // Words at their laid-out places (a long word may run past the right edge).
      o.forEachWord((it, wx, base) => {
        if (it.type === 'ink') {
          drawPolylines(ctx, it.strokes, { x: (wx - b.x) * scale, y: (base - b.y) * scale, scale });
        } else {
          // Typed words at the same place and size as in the page, as plain text.
          ctx.save();
          ctx.translate((wx - b.x) * scale, (base - b.y) * scale);
          ctx.scale(scale, scale);
          ctx.fillStyle = '#1d1d1f';
          ctx.font = typedFont(TEXT_FONT_SIZE);
          ctx.fillText(it.text, 0, 0);
          ctx.restore();
        }
      });
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      drawPolylines(ctx, o.strokes, { x, y, scale });
      ctx.restore();
    }
    ctx.strokeStyle = FRAME_COLOR;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);
  }
  drawPolylines(ctx, page.annotations.strokes, { x: -b.x * scale, y: -b.y * scale, scale });
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : undefined;
}
