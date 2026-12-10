// The guard of the translation (Р-4.6): a Russian text in src/ lives in a dictionary, or this fails. String and
// template literals are read by a parser, so comments (which may be in any language) do not count.

import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';
import { listFiles, projectRoot, readText } from '../build/pwaBuild.mjs';

/** The files that may hold Russian: the Russian dictionary of the app and the dictionaries of the viewer page. */
const DICTIONARIES = ['src/i18n/ru.ts', 'src/viewer/i18n.ts'];
const CYRILLIC = /\p{Script=Cyrillic}/u;

/** The texts of the literals of a script that have Cyrillic letters, with their line numbers. */
function russianLiterals(file: string, code: string): string[] {
  const parsed = parseSync(file, code);
  if (parsed.errors.length > 0) throw new Error(`${file} was not parsed: ${parsed.errors[0]!.message}`);
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object' || node === null) return;
    const n = node as { type?: string; value?: unknown; start?: number };
    const text = n.type === 'Literal' ? n.value : n.type === 'TemplateElement' ? (n.value as { raw: string }).raw : n.type === 'JSXText' ? n.value : null;
    if (typeof text === 'string' && CYRILLIC.test(text)) found.push(`${file}:${code.slice(0, n.start).split('\n').length}: ${text}`);
    Object.values(node).forEach(walk);
  };
  walk(parsed.program);
  return found;
}

/** What is left of a style sheet or a page without its comments. */
const uncommented = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '');

const read = (file: string) => readText(`${projectRoot()}/${file}`);
const sources = listFiles(`${projectRoot()}/src`).map((f) => `src/${f}`);

describe('no Russian text outside the dictionaries', () => {
  it('the detector sees strings and templates, and not comments', () => {
    const code = "// комментарий\n/* ещё */\nconst a = 'Меню';\nconst b = `x ${a} штрихов`;\nconst c = /[а-я]/;\n";
    expect(russianLiterals('x.ts', code)).toEqual(['x.ts:3: Меню', 'x.ts:4:  штрихов']);
  });

  it('every file of src/ is looked at', () => {
    const kinds = new Set(sources.map((f) => f.replace(/^.*\./, '')));
    expect([...kinds].sort()).toEqual(['css', 'js', 'ts']);
    for (const d of DICTIONARIES) expect(sources).toContain(d);
  });

  it('scripts have no Russian literals', () => {
    const scripts = sources.filter((f) => !f.endsWith('.css') && !DICTIONARIES.includes(f));
    expect(scripts.flatMap((f) => russianLiterals(f, read(f)))).toEqual([]);
  });

  it('style sheets and the pages of the build have no Russian outside comments', () => {
    const rest = [...sources.filter((f) => f.endsWith('.css')), 'index.html', 'view.html', 'public/manifest.webmanifest'];
    for (const file of rest) expect(uncommented(read(file)), file).not.toMatch(CYRILLIC);
  });
});
