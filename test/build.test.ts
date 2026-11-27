// The production build into a temporary directory: sub-path-ready (relative URLs),
// and sw.js precaches exactly the files of the build.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { SW_FILE, listFiles, makeTempDir, precacheList, projectRoot, readText, removeDir } from '../build/pwaBuild.mjs';

let out = '';
let files: string[] = [];

beforeAll(async () => {
  out = makeTempDir('whiteboard-build-test-');
  await build({ root: projectRoot(), logLevel: 'silent', build: { outDir: out, emptyOutDir: true } });
  files = listFiles(out);
}, 120_000);

afterAll(() => {
  if (out) removeDir(out);
});

function swPrecache(): string[] {
  const src = readText(`${out}/${SW_FILE}`);
  const m = /const PRECACHE = (\[[\s\S]*?\]);/.exec(src);
  if (!m) throw new Error('PRECACHE not found in sw.js');
  return JSON.parse(m[1]!) as string[];
}

describe('precache list (pure)', () => {
  it('keeps every build file but sw.js, source maps and dot-files', () => {
    expect(precacheList(['sw.js', 'index.html', 'assets/a-1.js', 'assets/a-1.js.map', '.nojekyll', 'icon-192.png'])).toEqual([
      'assets/a-1.js',
      'icon-192.png',
      'index.html',
    ]);
  });
});

describe('production build', () => {
  it('sw.js precaches every file of the build and nothing else', () => {
    const expected = files.filter((f) => f !== SW_FILE && !f.endsWith('.map'));
    expect(swPrecache().sort()).toEqual(expected.sort());
    for (const f of ['index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png']) expect(swPrecache()).toContain(f);
    expect(swPrecache().some((f) => /^assets\/.+\.js$/.test(f))).toBe(true);
    expect(swPrecache().some((f) => /^assets\/.+\.css$/.test(f))).toBe(true);
  });

  it('every local file index.html refers to is precached (the shell is consistent)', () => {
    const html = readText(`${out}/index.html`);
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!.replace(/^\.\//, ''));
    expect(refs.length).toBeGreaterThan(3);
    for (const r of refs) expect(swPrecache(), r).toContain(r);
  });

  it('the page of viewers (view.html, step 9.3) is in the build with its own small bundle, relative URLs, all of it precached', () => {
    expect(files).toContain('view.html');
    const html = readText(`${out}/view.html`);
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!.replace(/^\.\//, ''));
    expect(refs.some((r) => /^assets\/view-.+\.js$/.test(r))).toBe(true);
    for (const r of refs) {
      expect(r, r).not.toMatch(/^\/|^https?:/);
      expect(swPrecache(), r).toContain(r);
    }
    expect(swPrecache()).toContain('view.html');
  });

  it('the page of viewers carries none of the editor: it does not load the entry script of the app, and its scripts are small', () => {
    const scripts = (page: string) =>
      [...readText(`${out}/${page}`).matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    const app = scripts('index.html');
    const view = scripts('view.html');
    expect(app.length).toBeGreaterThan(0);
    expect(view.length).toBeGreaterThan(0);
    for (const f of app.filter((a) => /^assets\/main-/.test(a))) expect(view).not.toContain(f);
    const bytes = view.reduce((n, f) => n + readText(`${out}/${f}`).length, 0);
    expect(bytes).toBeLessThan(30_000); // the app's own script is about 150 000
    // None of the editor's modules: the strokes library, the camera, the page model.
    for (const f of view) expect(readText(`${out}/${f}`), f).not.toMatch(/perfect-freehand|getCoalescedEvents|whiteboard-shell/);
  });

  it('the address of the relay comes into the production build from .env.production (npm run deploy needs no variable)', () => {
    const all = files.filter((f) => f.endsWith('.js')).map((f) => readText(`${out}/${f}`)).join(' ');
    expect(all).toContain('https://portulano-relay.andrey-lebedenko.workers.dev');
    expect(readText(`${projectRoot()}/.env.production`)).toMatch(/^VITE_RELAY_URL=https:\/\/portulano-relay\.andrey-lebedenko\.workers\.dev$/m);
  });

  it('sw.js carries the build version and the template', () => {
    const src = readText(`${out}/${SW_FILE}`);
    expect(src).toMatch(/^const SW_VERSION = ".+";/);
    expect(src).toContain("addEventListener('install'");
  });

  it('index.html and manifest.webmanifest use relative URLs only (works from any sub-path)', () => {
    const html = readText(`${out}/index.html`);
    const urls = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(3);
    for (const u of urls) expect(u, u).not.toMatch(/^\/|^https?:/);
    const manifest = JSON.parse(readText(`${out}/manifest.webmanifest`)) as { start_url: string; scope: string; icons: { src: string }[] };
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    for (const i of manifest.icons) expect(i.src).not.toMatch(/^\//);
  });
});
