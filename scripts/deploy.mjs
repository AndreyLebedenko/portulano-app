// npm run deploy — publishes the build to GitHub Pages (Node, no dependencies).
//
//   npm run deploy              build, clone the site repository into a temporary
//                               directory OUTSIDE the project, replace its files with the
//                               build (+ .nojekyll), commit and push to `main`.
//   npm run deploy -- --dry-run build and prepare the publish directory only: no clone,
//   npm run deploy --dry-run    no commit, no push. The directory is kept and printed.
//
// Site repository: DEPLOY_REPO env or --repo=<url>; default below. The source
// repository is never written to: in it only `git rev-parse` / `git diff --quiet`
// run (build version, read-only).

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO = 'https://github.com/AndreyLebedenko/portulano-site.git';
const BRANCH = 'main';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
// `npm run deploy --dry-run` does not pass the flag to the script, npm sets npm_config_dry_run.
const dryRun = args.includes('--dry-run') || process.env.npm_config_dry_run === 'true';
const repo = args.find((a) => a.startsWith('--repo='))?.slice('--repo='.length) ?? process.env.DEPLOY_REPO ?? DEFAULT_REPO;

function run(cmd, cmdArgs, cwd, opts = {}) {
  console.log(`$ ${cmd} ${cmdArgs.join(' ')}${cwd !== ROOT ? `   (in ${cwd})` : ''}`);
  return execFileSync(cmd, cmdArgs, { cwd, stdio: 'inherit', ...opts });
}

function git(cwd, ...gitArgs) {
  if (path.resolve(cwd) === ROOT || path.resolve(cwd).startsWith(ROOT + path.sep)) {
    throw new Error(`refusing to run git inside the source repository: ${cwd}`);
  }
  return run('git', gitArgs, cwd);
}

function gitOk(cwd, ...gitArgs) {
  try {
    execFileSync('git', gitArgs, { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function emptyExceptGit(dir) {
  for (const e of fs.readdirSync(dir)) if (e !== '.git') fs.rmSync(path.join(dir, e), { recursive: true, force: true });
}

function check(siteDir) {
  const must = ['index.html', '.nojekyll', 'sw.js', 'manifest.webmanifest'];
  for (const f of must) if (!fs.existsSync(path.join(siteDir, f))) throw new Error(`publish directory has no ${f}`);
  const m = JSON.parse(fs.readFileSync(path.join(siteDir, 'manifest.webmanifest'), 'utf8'));
  for (const u of [m.start_url, m.scope, ...m.icons.map((i) => i.src)]) {
    if (/^\/|^https?:/.test(u)) throw new Error(`manifest.webmanifest has a non-relative URL: ${u}`);
  }
  const html = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8');
  for (const [, u] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (/^\/|^https?:/.test(u)) throw new Error(`index.html has a non-relative URL: ${u}`);
  }
}

function listFiles(dir, sub = '') {
  return fs
    .readdirSync(path.join(dir, sub), { withFileTypes: true })
    .filter((e) => e.name !== '.git')
    .flatMap((e) => (e.isDirectory() ? listFiles(dir, `${sub}${e.name}/`) : [`${sub}${e.name}`]));
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'portulano-deploy-'));
const buildDir = path.join(work, 'build');
console.log(`Deploy ${dryRun ? '(dry run) ' : ''}→ ${repo} (${BRANCH})\nWork directory: ${work}`);

// 1. Build into the work directory (typecheck + vite build); the project's dist/ is not used.
const npmCli = process.env.npm_execpath; // set when started through npm
const buildArgs = ['run', 'build', '--', '--outDir', buildDir, '--emptyOutDir'];
if (npmCli && /\.c?js$/.test(npmCli)) run(process.execPath, [npmCli, ...buildArgs], ROOT);
else run(['npm', ...buildArgs].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), [], ROOT, { shell: true });
const version = /const SW_VERSION = "([^"]*)"/.exec(fs.readFileSync(path.join(buildDir, 'sw.js'), 'utf8'))?.[1] ?? '?';

// 2. Publish directory: the site repository (or a plain directory in a dry run).
const siteDir = path.join(work, 'site');
if (dryRun) {
  fs.mkdirSync(siteDir);
} else {
  git(work, 'clone', '--depth', '1', repo, siteDir);
  if (!gitOk(siteDir, 'rev-parse', '--verify', 'HEAD')) git(siteDir, 'symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`); // empty repository
  else if (!gitOk(siteDir, 'rev-parse', '--verify', `refs/heads/${BRANCH}`)) throw new Error(`the site repository has no branch ${BRANCH}`);
  else git(siteDir, 'checkout', BRANCH);
  emptyExceptGit(siteDir);
}
fs.cpSync(buildDir, siteDir, { recursive: true });
fs.writeFileSync(path.join(siteDir, '.nojekyll'), '');
check(siteDir);

const files = listFiles(siteDir).sort();
console.log(`\nVersion: ${version}\nFiles (${files.length}):\n${files.map((f) => `  ${f}`).join('\n')}`);

if (dryRun) {
  console.log(`\nDry run: nothing committed or pushed. Publish directory: ${siteDir}`);
} else {
  git(siteDir, 'add', '--all');
  if (gitOk(siteDir, 'diff', '--cached', '--quiet')) {
    console.log('\nNothing changed since the last deploy.');
  } else {
    git(siteDir, '-c', 'commit.gpgsign=false', 'commit', '-m', `Deploy ${version}`);
    git(siteDir, 'push', 'origin', `HEAD:${BRANCH}`);
    console.log(`\nPublished ${version}.`);
  }
  fs.rmSync(work, { recursive: true, force: true });
}
