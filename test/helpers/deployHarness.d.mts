export function makeWorkDir(): string;
export function removeWorkDir(dir: string): void;
export function initBareRepo(dir: string): string;
export function writeBuild(dir: string, tag: string, indexRefTag?: string, eol?: string): string;
/** Breaks the viewer page of a fake build: removes view.html, or makes it refer to a file the build lacks. */
export function breakViewer(buildDir: string, how: 'remove' | 'missing-ref'): void;
export function runDeploy(bare: string, buildDir: string, extraEnv?: Record<string, string>): { ok: boolean; output: string };
export function repoFiles(bare: string): Record<string, string>;
export function commitCount(bare: string): number;
export function buildFiles(buildDir: string): Record<string, string>;
