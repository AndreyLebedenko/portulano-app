// scripts/deploy.mjs against a local bare repository in the temp directory (no network,
// nothing outside temp is written). Regression: step 2 deploy e4a9163 published a new
// JS file with the PREVIOUS index.html (same length, rewritten right after the clone),
// so the site referred to a JS file that no longer existed.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PUBLIC_README,
  README,
  breakViewer,
  buildFiles,
  commitCount,
  initBareRepo,
  makeWorkDir,
  precacheOnly,
  precacheReadme,
  projectHex,
  removeWorkDir,
  repoFiles,
  repoHex,
  runDeploy,
  writeBuild,
  writeSource,
} from './helpers/deployHarness.mjs';

let work = '';
beforeAll(() => {
  work = makeWorkDir();
});
afterAll(() => {
  if (work) removeWorkDir(work);
});

/** The site in the repository is exactly the build plus .nojekyll and the public README. */
function expectPublished(bare: string, build: string): void {
  expect(repoFiles(bare)).toEqual({ ...buildFiles(build), '.nojekyll': '', 'README.md': PUBLIC_README });
}

describe('deploy', () => {
  it('each deploy publishes exactly its build: index.html of the same length is updated, old assets removed', () => {
    const bare = initBareRepo(work);
    const tags = ['AAAAAAAA', 'BBBBBBBB', 'CCCCCCCC', 'DDDDDDDD'];
    for (const tag of tags) {
      const build = writeBuild(work, tag);
      const r = runDeploy(bare, build);
      expect(r.ok, r.output).toBe(true);
      expectPublished(bare, build);
      expect(repoFiles(bare)['index.html']).toContain(`assets/index-${tag}.js`);
    }
    expect(commitCount(bare)).toBe(tags.length);
  }, 120_000);

  it('a repeated deploy of the same build commits nothing and still verifies', () => {
    const dir = makeWorkDir();
    try {
      const bare = initBareRepo(dir);
      const build = writeBuild(dir, 'EEEEEEEE');
      expect(runDeploy(bare, build).ok).toBe(true);
      const r = runDeploy(bare, build);
      expect(r.ok, r.output).toBe(true);
      expect(r.output).toContain('the site already matches the build');
      expect(commitCount(bare)).toBe(1);
      expectPublished(bare, build);
    } finally {
      removeWorkDir(dir);
    }
  }, 60_000);

  it('a build whose index.html refers to a missing file is refused; the site stays as it was', () => {
    const dir = makeWorkDir();
    try {
      const bare = initBareRepo(dir);
      const good = writeBuild(dir, 'FFFFFFFF');
      expect(runDeploy(bare, good).ok).toBe(true);
      const broken = writeBuild(dir, 'GGGGGGGG', 'HHHHHHHH');
      const r = runDeploy(bare, broken);
      expect(r.ok).toBe(false);
      expect(r.output).toMatch(/index\.html refers to files missing from the build: assets\/index-HHHHHHHH\.js/);
      expectPublished(bare, good);
      expect(commitCount(bare)).toBe(1);
    } finally {
      removeWorkDir(dir);
    }
  }, 60_000);

  it('the page of viewers (view.html, step 9.3) is checked like the app: absent or referring to a missing file, the build is refused', () => {
    const dir = makeWorkDir();
    try {
      const bare = initBareRepo(dir);
      const good = writeBuild(dir, 'NNNNNNNN');
      expect(runDeploy(bare, good).ok).toBe(true);
      const noView = writeBuild(dir, 'OOOOOOOO');
      breakViewer(noView, 'remove');
      const a = runDeploy(bare, noView);
      expect(a.ok).toBe(false);
      expect(a.output).toMatch(/publish directory has no view\.html/);
      const badRef = writeBuild(dir, 'PPPPPPPP');
      breakViewer(badRef, 'missing-ref');
      const b = runDeploy(bare, badRef);
      expect(b.ok).toBe(false);
      expect(b.output).toMatch(/view\.html refers to files missing from the build: assets\/view-GONE\.js/);
      expectPublished(bare, good);
      expect(commitCount(bare)).toBe(1);
    } finally {
      removeWorkDir(dir);
    }
  }, 60_000);

  it('if a changed file did not get into the commit, the deploy fails and nothing is pushed', () => {
    const dir = makeWorkDir();
    try {
      const bare = initBareRepo(dir);
      const a = writeBuild(dir, 'JJJJJJJJ');
      expect(runDeploy(bare, a).ok).toBe(true);
      const b = writeBuild(dir, 'KKKKKKKK');
      // Exactly the e4a9163 failure: the new JS is staged, the new index.html is not.
      const r = runDeploy(bare, b, { DEPLOY_TEST_UNSTAGE: 'index.html' });
      expect(r.ok).toBe(false);
      expect(r.output).toMatch(/the commit does not match the build, nothing was pushed/);
      expect(r.output).toMatch(/differs from the build: index\.html/);
      expectPublished(bare, a);
      expect(commitCount(bare)).toBe(1);
    } finally {
      removeWorkDir(dir);
    }
  }, 60_000);

  it('CRLF files are published byte for byte despite core.autocrlf=true', () => {
    const dir = makeWorkDir();
    try {
      const bare = initBareRepo(dir);
      const lf = writeBuild(dir, 'LLLLLLLL');
      expect(runDeploy(bare, lf).ok).toBe(true);
      const crlf = writeBuild(dir, 'MMMMMMMM', 'MMMMMMMM', '\r\n');
      const r = runDeploy(bare, crlf);
      expect(r.ok, r.output).toBe(true);
      expectPublished(bare, crlf);
      expect(repoFiles(bare)['index.html']).toContain('\r\n');
    } finally {
      removeWorkDir(dir);
    }
  }, 60_000);
});

describe('the README of the site', () => {
  const inTmp = (test: (dir: string, bare: string) => void) => () => {
    const dir = makeWorkDir();
    try {
      test(dir, initBareRepo(dir));
    } finally {
      removeWorkDir(dir);
    }
  };

  it(
    'is published without the private parts, with LF line ends whatever the checkout, and is not precached',
    inTmp((dir, bare) => {
      const build = writeBuild(dir, 'QQQQQQQQ');
      const r = runDeploy(bare, build, {}, README.replaceAll('\n', '\r\n'));
      expect(r.ok, r.output).toBe(true);
      expect(repoFiles(bare)['README.md']).toBe(PUBLIC_README);
      expect(repoFiles(bare)['sw.js']).not.toContain('README');
    }),
    60_000,
  );

  it(
    'a mark without its pair, or one with a typo, stops the deploy; the site stays as it was',
    inTmp((dir, bare) => {
      const good = writeBuild(dir, 'RRRRRRRR');
      expect(runDeploy(bare, good).ok).toBe(true);
      const next = writeBuild(dir, 'SSSSSSSS');
      const start = '<!-- private:start -->';
      const end = '<!-- private:end -->';
      const cases: [string, RegExp][] = [
        [`# A\n${start}\nsecret\n`, /line 2: <!-- private:start --> without its pair/],
        [`# A\nsecret\n${end}\n`, /line 3: <!-- private:end --> without its pair/],
        [`# A\n${start}\n${start}\nsecret\n${end}\n`, /line 3: <!-- private:start --> without its pair/],
        [`# A\n<!-- private: start -->\nsecret\n<!-- private: end -->\n`, /line 2: not a mark of a private part/],
        [`# A\n<!-- private:start\nsecret\n`, /not closed/],
      ];
      for (const [readme, error] of cases) {
        const r = runDeploy(bare, next, {}, readme);
        expect([r.ok, readme]).toEqual([false, readme]);
        expect(r.output).toMatch(error);
      }
      expectPublished(bare, good);
      expect(commitCount(bare)).toBe(1);
    }),
    120_000,
  );

  it(
    'a relative link to a file that is not published stops the deploy; anchors, addresses and published files do not',
    inTmp((dir, bare) => {
      const build = writeBuild(dir, 'TTTTTTTT');
      const broken = ['[a](docs/a.md)', '[b](<.design/a spec.md>)', '![c](shot.png)', '[d]: ../d.md', '<a href="relay/README.md">e</a>', '[f](/view.html)'];
      for (const link of broken) {
        const r = runDeploy(bare, build, {}, `# A\n\n${link}\n`);
        expect([r.ok, link]).toEqual([false, link]);
        expect(r.output).toContain('README.md links to files that are not published');
      }
      const fine = '# A\n\n[a](#a) [b](https://example.invalid/x.md) [c](mailto:x@example.invalid) [d](view.html) [e](./icon.png#top)\n';
      const r = runDeploy(bare, build, {}, fine);
      expect(r.ok, r.output).toBe(true);
      expect(repoFiles(bare)['README.md']).toBe(fine);
      expect(commitCount(bare)).toBe(1);
    }),
    120_000,
  );

  it(
    'a Service Worker that would precache it is refused',
    inTmp((dir, bare) => {
      const build = writeBuild(dir, 'UUUUUUUU');
      precacheReadme(build);
      const r = runDeploy(bare, build);
      expect(r.ok).toBe(false);
      expect(r.output).toContain('sw.js precaches README.md');
    }),
    60_000,
  );

  // Bytes that text handling would spoil: a PNG signature (with CR LF), zero and 0xff.
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff];
  const PNG_HEX = '89504e470d0a1a0a00ff';

  it(
    'brings the images of docs/images/ it shows, byte for byte and not precached, and nothing else from there',
    inTmp((dir, bare) => {
      writeSource(bare, 'docs/images/shot.png', PNG);
      writeSource(bare, 'docs/images/more/b.JPG', PNG);
      writeSource(bare, 'docs/images/unused.png', PNG);
      writeSource(bare, 'docs/images/hidden.png', PNG);
      const build = writeBuild(dir, 'WWWWWWWW');
      const shown = '# A\n\n![s](docs/images/shot.png) <img src="./docs/images/more/b.JPG?raw=true">\n';
      const readme = `${shown}<!-- private:start -->\n![h](docs/images/hidden.png)\n<!-- private:end -->\n`;
      const r = runDeploy(bare, build, {}, readme);
      expect(r.ok, r.output).toBe(true);
      const files = repoFiles(bare);
      expect(Object.keys(files).filter((f) => f.startsWith('docs/')).sort()).toEqual(['docs/images/more/b.JPG', 'docs/images/shot.png']);
      expect(repoHex(bare, 'docs/images/shot.png')).toBe(PNG_HEX);
      expect(repoHex(bare, 'docs/images/more/b.JPG')).toBe(PNG_HEX);
      expect(files['README.md']).toBe(shown);
      expect(files['sw.js']).not.toContain('docs/');

      // A changed image is a change of the site.
      writeSource(bare, 'docs/images/shot.png', [...PNG, 1]);
      const again = runDeploy(bare, build, {}, readme);
      expect(again.ok, again.output).toBe(true);
      expect(repoHex(bare, 'docs/images/shot.png')).toBe(`${PNG_HEX}01`);
      expect(commitCount(bare)).toBe(2);
    }),
    120_000,
  );

  it(
    'any other file of the source repository, or a missing image, stops the deploy; the site stays as it was',
    inTmp((dir, bare) => {
      const good = writeBuild(dir, 'XXXXXXXX');
      expect(runDeploy(bare, good).ok).toBe(true);
      const next = writeBuild(dir, 'YYYYYYYY');
      writeSource(bare, 'secret.png', PNG);
      writeSource(bare, 'docs/secret.png', PNG);
      writeSource(bare, 'docs/images/shot.png', PNG);
      writeSource(bare, 'docs/images/notes.md', PNG);
      writeSource(bare, 'docs/images/.hidden.png', PNG);
      const notImage = 'not an image of docs/images/';
      const notPublished = 'links to files that are not published';
      const cases: [string, string][] = [
        ['docs/images/../secret.png', notImage],
        ['docs/images/../../secret.png', notImage],
        ['docs/images/%2e%2e/secret.png', notImage],
        ['docs/images/..\\secret.png', notImage],
        ['docs/images//shot.png', notImage],
        ['docs/images/notes.md', notImage],
        ['docs/images/.hidden.png', notImage],
        ['docs/images/gone.png', 'no such image: docs/images/gone.png'],
        ['docs/images/Shot.png', 'docs/images/Shot.png'],
        ['docs/secret.png', notPublished],
        ['secret.png', notPublished],
        ['../secret.png', notPublished],
        ['/docs/images/shot.png', notPublished],
        ['C:/docs/images/shot.png', notPublished],
      ];
      for (const [target, error] of cases) {
        const r = runDeploy(bare, next, {}, `# A\n\n![x](${target})\n`);
        expect([r.ok, target]).toEqual([false, target]);
        expect(r.output).toContain(error);
      }
      expectPublished(bare, good);
      expect(commitCount(bare)).toBe(1);
    }),
    180_000,
  );

  it(
    'a Service Worker that would precache an image of the README is refused',
    inTmp((dir, bare) => {
      writeSource(bare, 'docs/images/shot.png', PNG);
      const build = writeBuild(dir, 'ZZZZZZZZ');
      precacheOnly(build, 'docs/images/shot.png');
      const r = runDeploy(bare, build, {}, '![s](docs/images/shot.png)\n');
      expect(r.ok).toBe(false);
      expect(r.output).toContain('sw.js precaches docs/images/shot.png');
    }),
    60_000,
  );

  it(
    'the README of the project passes the checks and keeps nothing of the source repository',
    inTmp((dir, bare) => {
      const r = runDeploy(bare, writeBuild(dir, 'VVVVVVVV'), {}, null);
      expect(r.ok, r.output).toBe(true);
      const published = repoFiles(bare)['README.md']!;
      expect(published).toContain('is an ordinary zip archive.\n');
      expect(published).toContain('## Feedback');
      expect(published).not.toMatch(/## Development|docs\/(?!images\/)|\.design|private:|npm /);
      expect(published).toContain('(docs/images/screenshot.png)');
      expect(repoHex(bare, 'docs/images/screenshot.png')).toBe(projectHex('docs/images/screenshot.png'));
    }),
    60_000,
  );
});
