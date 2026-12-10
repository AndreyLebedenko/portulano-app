// The page of a viewer (step 9.3): the last frame large, a ribbon of thumbnails below it (new ones on the right),
// a tap on a thumbnail opens that frame, "Download" saves its PNG, "New frame →" appears while an earlier frame
// is open (both are pictograms; their names, in the viewer's language (i18n.ts), are in aria-label and title). All decisions are in viewerModel.ts; this module draws the model.
// Needs a browser; checked in Safari, Chrome and Firefox by hand (README).

import { iconButton } from '../app/icons';
import type { ViewerStrings } from './i18n';
import { statusMessage, type ViewerModel } from './viewerModel';

export interface ViewerHost {
  /** The words of the page in the viewer's language. */
  strings: ViewerStrings;
  /** Address of the image of a frame (throws when the relay is not configured). */
  frameUrl(n: number): string;
  /** File name of a downloaded frame. */
  fileName(n: number): string;
}

const THUMB_H = 72;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

export function mountViewer(root: HTMLElement, model: ViewerModel, host: ViewerHost): void {
  const t = host.strings;
  root.textContent = '';
  const bar = el('header', 'bar');
  const status = el('span', 'status');
  const counter = el('span', 'counter');
  const download = iconButton(t.download, 'download', () => {
    if (model.selected !== null) void downloadFrame(model.selected);
  }, 'download');
  download.type = 'button';
  bar.append(status, counter, download);

  const stage = el('main', 'stage');
  const img = el('img', 'frame');
  img.alt = t.frameAlt;
  img.decoding = 'async';
  // CORS mode like the thumbnails and the download (fetch): an image loaded without it is cached without the
  // CORS headers, and the same address then cannot be read by fetch (the relay answers with them only to a request that has an Origin).
  img.crossOrigin = 'anonymous';
  const message = el('div', 'message');
  const fresh = iconButton(t.newFrame, 'newFrame', () => model.showLatest(), 'fresh');
  fresh.type = 'button';
  stage.append(img, message, fresh);

  const strip = el('footer', 'strip');
  strip.setAttribute('role', 'listbox');
  root.append(bar, stage, strip);

  const thumbs = new Map<number, HTMLButtonElement>();
  const thumbQueue: number[] = [];
  let thumbsBusy = false;
  let shown: number | null | undefined; // undefined: nothing drawn yet
  let generation = 0;

  async function loadThumbs(): Promise<void> {
    if (thumbsBusy) return;
    thumbsBusy = true;
    const gen = generation;
    try {
      while (thumbQueue.length > 0 && gen === generation) {
        const n = thumbQueue.shift()!;
        const button = thumbs.get(n);
        if (!button) continue;
        try {
          const res = await fetch(host.frameUrl(n));
          if (!res.ok) throw new Error(String(res.status));
          const bitmap = await createImageBitmap(await res.blob());
          if (gen !== generation || !thumbs.has(n)) {
            bitmap.close();
            continue;
          }
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const canvas = el('canvas');
          canvas.height = Math.round(THUMB_H * dpr);
          canvas.width = Math.max(1, Math.round((bitmap.width / bitmap.height) * canvas.height));
          canvas.style.height = `${THUMB_H}px`;
          canvas.style.width = `${canvas.width / dpr}px`;
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          bitmap.close();
          button.querySelector('canvas')?.remove();
          button.prepend(canvas);
          button.classList.add('ready');
        } catch {
          // The number stays as the thumbnail; a tap still opens the frame.
        }
      }
    } finally {
      thumbsBusy = false;
    }
  }

  function addThumb(n: number): void {
    const b = el('button', 'thumb');
    b.type = 'button';
    b.setAttribute('role', 'option');
    b.setAttribute('aria-label', t.thumbLabel(n));
    b.append(el('span', 'num', String(n)));
    b.addEventListener('click', () => model.select(n));
    strip.append(b);
    thumbs.set(n, b);
    thumbQueue.push(n);
  }

  function showFrame(n: number | null): void {
    if (n === shown) return;
    shown = n;
    message.classList.remove('hidden');
    if (n === null) {
      img.removeAttribute('src');
      img.classList.add('hidden');
      return;
    }
    img.classList.remove('hidden');
    img.classList.add('loading');
    try {
      img.src = host.frameUrl(n);
    } catch {
      img.removeAttribute('src');
    }
  }

  img.addEventListener('load', () => img.classList.remove('loading', 'failed'));
  img.addEventListener('error', () => {
    if (typeof shown === 'number') img.classList.add('failed');
  });
  img.addEventListener('click', () => {
    // A frame that did not load: a tap tries again.
    if (img.classList.contains('failed') && typeof shown === 'number') {
      img.classList.remove('failed');
      img.src = host.frameUrl(shown);
    }
  });

  async function downloadFrame(n: number): Promise<void> {
    const url = host.frameUrl(n);
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(String(res.status));
      const href = URL.createObjectURL(await res.blob());
      const a = el('a');
      a.href = href;
      a.download = host.fileName(n);
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
    } catch {
      window.open(url, '_blank', 'noopener'); // the browser's own "save image"
    }
  }

  function render(): void {
    const text = statusMessage(model.status, t);
    const over = model.over;
    status.textContent = model.status === 'live' ? t.live : over ? '' : (text ?? '');
    status.classList.toggle('warn', model.status === 'offline');
    counter.textContent = model.selected !== null ? t.counter(model.frames.findIndex((f) => f.n === model.selected) + 1, model.frames.length) : '';
    download.disabled = model.selected === null;
    download.classList.toggle('hidden', model.selected === null);

    if (over) {
      // The ribbon is cleared: nothing of the show stays on the page.
      generation++;
      thumbQueue.length = 0;
      thumbs.clear();
      strip.textContent = '';
      showFrame(null);
      message.textContent = text ?? '';
      message.classList.add('big');
    } else {
      const known = new Set(model.frames.map((f) => f.n));
      for (const f of model.frames) if (!thumbs.has(f.n)) addThumb(f.n);
      for (const n of [...thumbs.keys()]) if (!known.has(n)) (thumbs.get(n)!.remove(), thumbs.delete(n));
      void loadThumbs();
      showFrame(model.selected);
      message.classList.remove('big');
      message.textContent = model.selected === null ? (model.status === 'offline' ? t.offline : model.status === 'connecting' ? t.connecting : t.waitingFirst) : '';
      message.classList.toggle('hidden', model.selected !== null);
      for (const [n, b] of thumbs) {
        const on = n === model.selected;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      }
      thumbs.get(model.selected ?? -1)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    fresh.classList.toggle('hidden', !model.hasNew);
    strip.classList.toggle('hidden', model.frames.length === 0);
  }

  model.onChange(render);
  render();
}
