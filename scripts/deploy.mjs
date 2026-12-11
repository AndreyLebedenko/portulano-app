// npm run deploy — publishes the build to GitHub Pages (Node, no dependencies).
//
//   npm run deploy              build, clone the site repository into a temporary
//                               directory OUTSIDE the project, replace its files with the
//                               build (+ .nojekyll and README.md), commit and push to `main`.
//   npm run deploy -- --dry-run build and prepare the publish directory only: no clone,
//   npm run deploy --dry-run    no commit, no push. The directory is kept and printed.
//
// Site repository: DEPLOY_REPO env or --repo=<url>; default below. The source
// repository is never written to: in it only `git rev-parse` / `git diff --quiet`
// run (build version, read-only).
//
// README.md of the site is the project's one without the parts for developers (they link to files of
// the source repository): everything between <!-- private:start --> and <!-- private:end -->. The images it shows from
// docs/images/ are copied to the same paths; nothing else of the source repository is.
//
// Safety (after deploy e4a9163 published a new JS with the previous index.html):
//  - the build is checked first: index.html and sw.js refer only to files of the build;
//  - README.md: the marks come in pairs, its images are plain image files of docs/images/, no relative link
//    to a file that is not published, and neither it nor the images are precached by the Service Worker;
//  - the site clone has core.autocrlf=false (bytes are published exactly) and its index is
//    rebuilt from scratch (`git rm --cached` + `git add --all`), so no stat cache decides
//    what changed;
//  - after the commit, HEAD is compared with the build file by file (blob hash of the exact
//    bytes, no extra and no missing files); on any difference nothing is pushed.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO = 'https://github.com/AndreyLebedenko/portulano-site.git';
const BRANCH = 'main';
const IMAGES_DIR = 'docs/images/';
const IMAGE_PATH = /^docs\/images\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.(?:png|jpe?g|gif|webp|svg)$/i;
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

/**
 * The README without its private parts, with LF line ends. A mark without its pair, or a comment that speaks of
 * "private" and is not one of the two marks (a typo would publish what it meant to hide), is an error.
 */
function publicReadme(source) {
  const text = source.replace(/\r\n/g, '\n');
  const lineOf = (i) => text.slice(0, i).split('\n').length;
  let kept = '';
  let from = 0;
  let open = -1;
  for (const m of text.matchAll(/<!--[\s\S]*?-->/g)) {
    if (!/private/i.test(m[0])) continue;
    const kind = /^<!-- private:(start|end) -->$/.exec(m[0])?.[1];
    if (!kind) throw new Error(`README line ${lineOf(m.index)}: not a mark of a private part: ${m[0].split('\n')[0]}`);
    if ((kind === 'start') !== open < 0) throw new Error(`README line ${lineOf(m.index)}: ${m[0]} without its pair`);
    if (kind === 'start') {
      open = m.index;
      continue;
    }
    const end = m.index + m[0].length;
    // Marks on lines of their own take their line ends with them.
    const wholeLines = (open === 0 || text[open - 1] === '\n') && text[end] === '\n';
    kept += text.slice(from, open);
    from = wholeLines ? end + 1 : end;
    open = -1;
  }
  if (open >= 0) throw new Error(`README line ${lineOf(open)}: <!-- private:start --> without its pair`);
  const result = `${(kept + text.slice(from)).trimEnd()}\n`;
  if (/<!--\s*private/i.test(result)) throw new Error('README has a mark of a private part that is not closed');
  return result;
}

/** Targets of the links of a Markdown text: inline, reference definitions and HTML attributes. */
function linksOf(markdown) {
  const found = markdown.matchAll(/\]\(\s*(<[^>]*>|[^()\s]+)|^ {0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)|\b(?:href|src)\s*=\s*["']([^"']*)["']/gm);
  return [...found].map((m) => (m[1] ?? m[2] ?? m[3]).replace(/^<|>$/g, ''));
}

/** Relative targets of the README (no query, anchor or leading "./"); anchors and addresses with a scheme are free. */
function localLinks(markdown) {
  return linksOf(markdown)
    .filter((u) => !/^(?:#|\/\/|[a-z][a-z0-9+.-]+:)/i.test(u)) // a scheme has two letters or more: "C:" is a drive
    .map((u) => u.split(/[?#]/)[0].replace(/^\.\//, ''));
}

/**
 * The images the README shows from docs/images/: the only files of the source repository that go to
 * the site. A path that is not a plain image name there (no "..", no dot-files), a missing file, or one that is
 * not the very file named (a symbolic link, another letter case) is an error.
 */
function readmeImages(markdown, sourceDir) {
  const images = [...new Set(localLinks(markdown).filter((u) => u.startsWith(IMAGES_DIR)))];
  for (const image of images) {
    if (!IMAGE_PATH.test(image)) throw new Error(`README.md: not an image of ${IMAGES_DIR}: ${image}`);
    const file = path.join(sourceDir, ...image.split('/'));
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`README.md: no such image: ${image}`);
    if (fs.realpathSync.native(file) !== path.join(fs.realpathSync.native(sourceDir), ...image.split('/'))) {
      throw new Error(`README.md: ${image} is a symbolic link or is spelled in another letter case`);
    }
  }
  return images;
}

/** Relative links of the README must lead to published files. */
function checkReadme(siteDir) {
  const published = new Set(listFiles(siteDir));
  const broken = localLinks(fs.readFileSync(path.join(siteDir, 'README.md'), 'utf8')).filter((u) => !published.has(u));
  if (broken.length) throw new Error(`README.md links to files that are not published: ${broken.join(', ')}`);
}

function check(siteDir, images) {
  // view.html: the page of viewers of a push presentation (step 9.3), a second page of the same build.
  const must = ['index.html', 'view.html', '.nojekyll', 'sw.js', 'manifest.webmanifest', 'README.md'];
  for (const f of must) if (!fs.existsSync(path.join(siteDir, f))) throw new Error(`publish directory has no ${f}`);
  const exists = (rel) => fs.existsSync(path.join(siteDir, ...rel.split('/')));
  for (const page of ['index.html', 'view.html']) {
    const html = fs.readFileSync(path.join(siteDir, page), 'utf8');
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((u) => !/^[a-z]+:|^\/\/|^#/i.test(u))
      .map((u) => u.replace(/^\.\//, '').split(/[?#]/)[0]);
    const missingRefs = refs.filter((r) => !exists(r));
    if (missingRefs.length) throw new Error(`${page} refers to files missing from the build: ${missingRefs.join(', ')}`);
    for (const [, u] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^\/|^https?:/.test(u)) throw new Error(`${page} has a non-relative URL: ${u}`);
    }
  }
  const precache = /const PRECACHE = (\[[\s\S]*?\]);/.exec(fs.readFileSync(path.join(siteDir, 'sw.js'), 'utf8'));
  if (!precache) throw new Error('sw.js has no PRECACHE list');
  const list = JSON.parse(precache[1]);
  const missingPre = list.filter((r) => !exists(r));
  if (missingPre.length) throw new Error(`sw.js precaches files missing from the build: ${missingPre.join(', ')}`);
  // The README and its images are for the readers of the site repository, not files of the app.
  const notApp = list.filter((r) => ['README.md', ...images].includes(r.replace(/^\.\//, '')));
  if (notApp.length) throw new Error(`sw.js precaches ${notApp.join(', ')}`);
  checkReadme(siteDir);
  // The viewer page and its files are precached with the rest (the build lists every file); the worker lets its navigation through to the network.
  const m = JSON.parse(fs.readFileSync(path.join(siteDir, 'manifest.webmanifest'), 'utf8'));
  for (const u of [m.start_url, m.scope, ...m.icons.map((i) => i.src)]) {
    if (/^\/|^https?:/.test(u)) throw new Error(`manifest.webmanifest has a non-relative URL: ${u}`);
  }
}

/** HEAD of the site clone must hold exactly `files`, byte for byte. */
function verifyHead(siteDir, files) {
  const tree = new Map();
  const ls = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], { cwd: siteDir, encoding: 'utf8' });
  for (const e of ls.split('\0').filter(Boolean)) {
    const tab = e.indexOf('\t');
    tree.set(e.slice(tab + 1), e.slice(0, tab).split(' ')[2]);
  }
  const hashes = execFileSync('git', ['hash-object', '--no-filters', '--', ...files], { cwd: siteDir, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/);
  const problems = [];
  files.forEach((f, i) => {
    const h = tree.get(f);
    if (!h) problems.push(`missing in the commit: ${f}`);
    else if (h !== hashes[i]) problems.push(`differs from the build: ${f}`);
  });
  for (const p of tree.keys()) if (!files.includes(p)) problems.push(`not in the build: ${p}`);
  if (problems.length) throw new Error(`the commit does not match the build, nothing was pushed:\n  ${problems.join('\n  ')}`);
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

// The README first: a bad mark or image stops the deploy before anything is built.
//    --readme=<file>: another source, its images beside it (tests of this script).
const readmeFile = args.find((a) => a.startsWith('--readme='))?.slice('--readme='.length) ?? path.join(ROOT, 'README.md');
const readme = publicReadme(fs.readFileSync(readmeFile, 'utf8'));
const sourceDir = path.dirname(path.resolve(readmeFile));
const images = readmeImages(readme, sourceDir);

// 1. Build into the work directory (typecheck + vite build); the project's dist/ is not used.
//    --build-dir=<dir>: publish a ready build instead (tests of this script).
const readyBuild = args.find((a) => a.startsWith('--build-dir='))?.slice('--build-dir='.length);
if (readyBuild) {
  fs.cpSync(readyBuild, buildDir, { recursive: true });
} else {
  const npmCli = process.env.npm_execpath; // set when started through npm
  const buildArgs = ['run', 'build', '--', '--outDir', buildDir, '--emptyOutDir'];
  if (npmCli && /\.c?js$/.test(npmCli)) run(process.execPath, [npmCli, ...buildArgs], ROOT);
  else run(['npm', ...buildArgs].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '), [], ROOT, { shell: true });
}
const version = /const SW_VERSION = "([^"]*)"/.exec(fs.readFileSync(path.join(buildDir, 'sw.js'), 'utf8'))?.[1] ?? '?';

// 2. Publish directory: the site repository (or a plain directory in a dry run).
const siteDir = path.join(work, 'site');
if (dryRun) {
  fs.mkdirSync(siteDir);
} else {
  // Exact bytes: no CRLF conversion in the site repository (overrides the user's core.autocrlf).
  git(work, 'clone', '--depth', '1', '--config', 'core.autocrlf=false', '--config', 'core.safecrlf=false', repo, siteDir);
  if (!gitOk(siteDir, 'rev-parse', '--verify', 'HEAD')) git(siteDir, 'symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`); // empty repository
  else if (!gitOk(siteDir, 'rev-parse', '--verify', `refs/heads/${BRANCH}`)) throw new Error(`the site repository has no branch ${BRANCH}`);
  else git(siteDir, 'checkout', BRANCH);
  emptyExceptGit(siteDir);
}
fs.cpSync(buildDir, siteDir, { recursive: true });
fs.writeFileSync(path.join(siteDir, '.nojekyll'), '');
fs.writeFileSync(path.join(siteDir, 'README.md'), readme);
for (const image of images) {
  fs.mkdirSync(path.join(siteDir, path.dirname(image)), { recursive: true });
  fs.copyFileSync(path.join(sourceDir, image), path.join(siteDir, image));
}
check(siteDir, images);

const files = listFiles(siteDir).sort();
console.log(`\nVersion: ${version}\nFiles (${files.length}):\n${files.map((f) => `  ${f}`).join('\n')}`);

if (dryRun) {
  console.log(`\nDry run: nothing committed or pushed. Publish directory: ${siteDir}`);
} else {
  // Rebuild the index from the files themselves: nothing is decided by cached stat data.
  git(siteDir, 'rm', '-r', '-q', '--cached', '--ignore-unmatch', '.');
  git(siteDir, 'add', '--all');
  // Test hook (test/deploy.test.ts): simulate a file that `git add` failed to stage.
  const unstage = process.env.DEPLOY_TEST_UNSTAGE;
  if (unstage && gitOk(siteDir, 'rev-parse', '--verify', 'HEAD')) git(siteDir, 'reset', '-q', 'HEAD', '--', unstage);
  const changed = !gitOk(siteDir, 'diff', '--cached', '--quiet');
  if (changed) git(siteDir, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `Deploy ${version}`);
  verifyHead(siteDir, files);
  if (changed) {
    git(siteDir, 'push', 'origin', `HEAD:${BRANCH}`);
    console.log(`\nPublished ${version}.`);
  } else {
    console.log('\nNothing changed since the last deploy (the site already matches the build).');
  }
  fs.rmSync(work, { recursive: true, force: true });
}
