import type { Plugin } from 'vite';

export const SW_FILE: string;
export function appVersion(now?: Date): string;
export function listFiles(dir: string): string[];
export function precacheList(files: readonly string[]): string[];
export function swSource(template: string, version: string, precache: readonly string[]): string;
export function readSwTemplate(): string;
export function pwaPlugin(version: string): Plugin;
export function projectRoot(): string;
export function makeTempDir(prefix: string): string;
export function removeDir(dir: string): void;
export function readText(file: string): string;
