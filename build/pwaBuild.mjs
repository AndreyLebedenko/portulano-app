// Build-time PWA helpers (Node, no dependencies): build version, the Service Worker
// precache list and the Vite plugin that writes <outDir>/sw.js after the build.
// Plain .mjs with types in pwaBuild.d.mts: the project has no @types/node.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SW_FILE = 'sw.js';
const SW_TEMPLATE = path.join(ROOT, 'src', 'sw', 'sw.js');

/** Short commit hash (with "+" if the working tree has changes) and the build time, UTC. */
export function appVersion(now = new Date()) {
  let commit = 'nogit';
  // Read-only git commands; GIT_OPTIONAL_LOCKS=0 — not even an index refresh is written.
  const opts = { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } };
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], opts).trim();
    try {
      execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], opts);
    } catch {
      commit += '+'; // tracked files differ from the commit
    }
  } catch {
    /* no git: keep "nogit" */
  }
  const time = now.toISOString().slice(0, 16).replace('T', ' ');
  return `${commit} ${time}Z`;
}

/** All files under `dir`, relative, with "/" separators, sorted. */
export function listFiles(dir) {
  const out = [];
  const walk = (sub) => {
    for (const e of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else out.push(rel);
    }
  };
  walk('');
  return out.sort();
}

/**
 * Files the Service Worker precaches: every file of the build except the worker
 * itself, source maps and dot-files (e.g. .nojekyll). URLs relative to sw.js.
 */
export function precacheList(files) {
  return files
    .filter((f) => f !== SW_FILE && !f.endsWith('.map') && !f.split('/').some((part) => part.startsWith('.')))
    .slice()
    .sort();
}

/** Final sw.js: constants prepended to the template. */
export function swSource(template, version, precache) {
  return `const SW_VERSION = ${JSON.stringify(version)};\nconst PRECACHE = ${JSON.stringify(precache, null, 2)};\n\n${template}`;
}

export function readSwTemplate() {
  return fs.readFileSync(SW_TEMPLATE, 'utf8');
}

/** Vite plugin: after the bundle and the public files are written, writes sw.js. */
export function pwaPlugin(version) {
  let outDir = '';
  return {
    name: 'whiteboard-pwa-sw',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      sequential: true,
      order: 'post',
      handler() {
        const list = precacheList(listFiles(outDir));
        if (!list.includes('index.html')) throw new Error('pwa: index.html is missing in the build');
        fs.writeFileSync(path.join(outDir, SW_FILE), swSource(readSwTemplate(), version, list));
      },
    },
  };
}

// ---------- helpers for tests and the deploy script ----------

export function projectRoot() {
  return ROOT;
}

export function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

export function readText(file) {
  return fs.readFileSync(file, 'utf8');
}
