// scripts/deploy.mjs against a local bare repository in the temp directory (no network,
// nothing outside temp is written). Regression: step 2 deploy e4a9163 published a new
// JS file with the PREVIOUS index.html (same length, rewritten right after the clone),
// so the site referred to a JS file that no longer existed.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { breakViewer, buildFiles, commitCount, initBareRepo, makeWorkDir, removeWorkDir, repoFiles, runDeploy, writeBuild } from './helpers/deployHarness.mjs';

let work = '';
beforeAll(() => {
  work = makeWorkDir();
});
afterAll(() => {
  if (work) removeWorkDir(work);
});

/** The site in the repository is exactly the build plus .nojekyll. */
function expectPublished(bare: string, build: string): void {
  expect(repoFiles(bare)).toEqual({ ...buildFiles(build), '.nojekyll': '' });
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
