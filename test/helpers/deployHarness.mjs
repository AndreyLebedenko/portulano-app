// Test harness for scripts/deploy.mjs: a local bare repository in the system temp
// directory plays the site repository. Every git write happens there (outside the
// project); the script is always given an explicit --repo and --build-dir.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEPLOY = path.join(ROOT, 'scripts', 'deploy.mjs');
const TMP = fs.realpathSync(os.tmpdir());

function insideTmp(p) {
  const r = fs.realpathSync(p);
  if (!r.startsWith(TMP + path.sep)) throw new Error(`not in the temp directory: ${r}`);
  if (r.startsWith(ROOT)) throw new Error(`inside the project: ${r}`);
  return r;
}

/** A fixed identity for commits; core.autocrlf=true (as on the user's machine) comes from a temp global config. */
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'deploy-test',
  GIT_AUTHOR_EMAIL: 'deploy-test@example.invalid',
  GIT_COMMITTER_NAME: 'deploy-test',
  GIT_COMMITTER_EMAIL: 'deploy-test@example.invalid',
};

export function makeWorkDir() {
  const dir = insideTmp(fs.mkdtempSync(path.join(TMP, 'deploy-test-')));
  // Like the user's machine (Git for Windows): core.autocrlf=true outside the repository.
  fs.writeFileSync(path.join(dir, 'gitconfig'), '[core]\n\tautocrlf = true\n');
  return dir;
}

export function removeWorkDir(dir) {
  fs.rmSync(insideTmp(dir), { recursive: true, force: true });
}

export function initBareRepo(dir) {
  const bare = path.join(insideTmp(dir), 'site.git');
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=main', bare], { env: { ...process.env, ...GIT_ENV } });
  return bare;
}

/**
 * A fake build whose index.html refers to assets/index-<tag>.js. Different tags give
 * index.html files of the SAME length (as Vite's 8-character hashes do).
 * `indexRefTag` ≠ `tag` makes an inconsistent build (index.html refers to a missing JS).
 */
export function writeBuild(dir, tag, indexRefTag = tag, eol = '\n') {
  const b = path.join(insideTmp(dir), `build-${tag}`);
  fs.mkdirSync(path.join(b, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(b, 'index.html'), `<!doctype html>${eol}<link rel="manifest" href="manifest.webmanifest" />${eol}<script type="module" src="./assets/index-${indexRefTag}.js"></script>${eol}`);
  fs.writeFileSync(path.join(b, 'assets', `index-${tag}.js`), `console.log(${JSON.stringify(tag)});\n`);
  // The page of viewers (step 9.3): a second page of the build with a script of its own.
  fs.writeFileSync(path.join(b, 'view.html'), `<!doctype html>${eol}<script type="module" src="./assets/view-${tag}.js"></script>${eol}`);
  fs.writeFileSync(path.join(b, 'assets', `view-${tag}.js`), `console.log("view-" + ${JSON.stringify(tag)});\n`);
  fs.writeFileSync(path.join(b, 'sw.js'), `const SW_VERSION = "${tag}";\nconst PRECACHE = ["assets/index-${tag}.js","assets/view-${tag}.js","index.html","manifest.webmanifest","icon.png","view.html"];\n`);
  fs.writeFileSync(path.join(b, 'manifest.webmanifest'), JSON.stringify({ start_url: './', scope: './', icons: [{ src: 'icon.png' }] }));
  fs.writeFileSync(path.join(b, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return b;
}

/** Breaks the viewer page of a fake build: removes view.html, or makes it refer to a file the build lacks. */
export function breakViewer(buildDir, how) {
  const file = path.join(insideTmp(buildDir), 'view.html');
  if (how === 'remove') fs.rmSync(file);
  else fs.writeFileSync(file, ['<!doctype html>', '<script type="module" src="./assets/view-GONE.js"></script>', ''].join('\n'));
}

/** Makes the Service Worker of a fake build precache a README.md. */
export function precacheReadme(buildDir) {
  const dir = insideTmp(buildDir);
  fs.writeFileSync(path.join(dir, 'README.md'), 'x');
  fs.writeFileSync(path.join(dir, 'sw.js'), 'const SW_VERSION = "x";\nconst PRECACHE = ["README.md"];\n');
}

/** A README with private parts (a whole section and a piece of a sentence), and what is left of it. */
export const README = [
  '# App',
  '',
  'A zip archive<!-- private:start -->, see [format](docs/format.md)<!-- private:end -->.',
  '',
  '<!-- private:start -->',
  '## Development',
  'See [spec](<.design/a spec.md>).',
  '<!-- private:end -->',
  '',
].join('\n');
export const PUBLIC_README = '# App\n\nA zip archive.\n';

/** A file of the source repository: it lies beside the README that runDeploy publishes from. */
export function writeSource(bare, rel, bytes) {
  const file = path.join(path.dirname(insideTmp(bare)), ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(bytes));
}

/** The exact bytes of a file of `main` in the bare repository, as hex. */
export function repoHex(bare, name) {
  return execFileSync('git', ['--git-dir', insideTmp(bare), 'show', `main:${name}`]).toString('hex');
}

/** The exact bytes of a file of the project, as hex. */
export function projectHex(rel) {
  return fs.readFileSync(path.join(ROOT, ...rel.split('/'))).toString('hex');
}

/** Makes the Service Worker of a fake build precache one file, which the build need not have. */
export function precacheOnly(buildDir, name) {
  const dir = insideTmp(buildDir);
  fs.writeFileSync(path.join(dir, 'sw.js'), `const SW_VERSION = "x";\nconst PRECACHE = ${JSON.stringify([name])};\n`);
}

/**
 * Runs the deploy script against the bare repository; returns { ok, output }. `readme`: the text of the README
 * to publish from (by default README above); null: the README of the project.
 */
export function runDeploy(bare, buildDir, extraEnv = {}, readme = README) {
  insideTmp(bare);
  insideTmp(buildDir);
  const env = { ...process.env, ...GIT_ENV, GIT_CONFIG_GLOBAL: path.join(path.dirname(bare), 'gitconfig'), ...extraEnv };
  delete env.npm_config_dry_run;
  delete env.DEPLOY_REPO;
  const args = [DEPLOY, `--repo=${bare}`, `--build-dir=${buildDir}`];
  if (readme !== null) {
    const file = path.join(path.dirname(bare), 'README.source.md');
    fs.writeFileSync(file, readme);
    args.push(`--readme=${file}`);
  }
  try {
    const output = execFileSync(process.execPath, args, {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output };
  } catch (e) {
    return { ok: false, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** Files of `main` in the bare repository: path → content (exact bytes as utf8/latin1-safe Buffer). */
export function repoFiles(bare) {
  insideTmp(bare);
  const names = execFileSync('git', ['--git-dir', bare, 'ls-tree', '-r', '--name-only', '-z', 'main'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const out = {};
  for (const n of names) out[n] = execFileSync('git', ['--git-dir', bare, 'show', `main:${n}`]).toString('utf8');
  return out;
}

export function commitCount(bare) {
  return Number(execFileSync('git', ['--git-dir', insideTmp(bare), 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim());
}

/** Build directory files: path → content. */
export function buildFiles(buildDir) {
  const out = {};
  const walk = (sub) => {
    for (const e of fs.readdirSync(path.join(buildDir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else out[rel] = fs.readFileSync(path.join(buildDir, rel)).toString('utf8');
    }
  };
  walk('');
  return out;
}
