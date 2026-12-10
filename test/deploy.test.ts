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
  precacheReadme,
  removeWorkDir,
  repoFiles,
  runDeploy,
  writeBuild,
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

  it(
    'the README of the project passes the checks and keeps nothing of the source repository',
    inTmp((dir, bare) => {
      const r = runDeploy(bare, writeBuild(dir, 'VVVVVVVV'), {}, null);
      expect(r.ok, r.output).toBe(true);
      const published = repoFiles(bare)['README.md']!;
      expect(published).toContain('is an ordinary zip archive.\n');
      expect(published).toContain('## Feedback');
      expect(published).not.toMatch(/## Development|docs\/|\.design|private:|npm /);
    }),
    60_000,
  );
});
