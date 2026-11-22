// Flow file of a text block (objects/<id>.flow.json, docs/wbpage-format.md):
// the order of the words and, for an InkGlyph, its range of strokes in the block's
// .ink and its width. The layout is derived and not stored. UTF-8 JSON, written
// compactly and deterministically (the same flow always gives the same bytes).

import type { Stroke } from '../ink/stroke';
import { BASELINE, LINE_HEIGHT, type FlowItem } from './textFlow';

export const FLOW_VERSION = 1;

/** Key of a text block's flow among the content blobs of a stored page (next to `<id>` for its .ink). */
export function flowKey(objectId: string): string {
  return `${objectId}.flow`;
}

export function isFlowKey(key: string): boolean {
  return key.endsWith('.flow');
}

export function flowRefFor(objectId: string): string {
  return `objects/${objectId}.flow.json`;
}

type ItemJson = { type: 'ink'; first: number; count: number; width: number } | { type: 'text'; text: string };

interface FlowJson {
  version: number;
  lineHeight: number;
  baseline: number;
  items: ItemJson[];
}

/** Strokes of all InkGlyphs in flow order: the content of the block's .ink. */
export function flowStrokes(items: readonly FlowItem[]): Stroke[] {
  const out: Stroke[] = [];
  for (const it of items) if (it.type === 'ink') out.push(...it.strokes);
  return out;
}

export function encodeFlow(items: readonly FlowItem[]): Uint8Array {
  let first = 0;
  const json: FlowJson = {
    version: FLOW_VERSION,
    lineHeight: LINE_HEIGHT,
    baseline: BASELINE,
    items: items.map((it): ItemJson => {
      if (it.type === 'text') return { type: 'text', text: it.text };
      const r: ItemJson = { type: 'ink', first, count: it.strokes.length, width: it.width };
      first += it.strokes.length;
      return r;
    }),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

function fail(msg: string): never {
  throw new Error(`flow: ${msg}`);
}

/**
 * Flow bytes + the decoded strokes of the block's .ink → the flow items. Throws when
 * the file is not a flow of this version and line metrics, or the ranges do not
 * cover the strokes exactly in order (the block is then read-only, bytes kept).
 */
export function parseFlow(bytes: Uint8Array, strokes: readonly Stroke[]): FlowItem[] {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (e) {
    fail(`not JSON: ${String(e)}`);
  }
  if (typeof v !== 'object' || v === null) fail('not an object');
  const o = v as Record<string, unknown>;
  if (o.version !== FLOW_VERSION) fail(`version ${String(o.version)} is not supported`);
  if (o.lineHeight !== LINE_HEIGHT || o.baseline !== BASELINE) {
    fail(`line metrics ${String(o.lineHeight)}/${String(o.baseline)} differ from ${LINE_HEIGHT}/${BASELINE}`);
  }
  if (!Array.isArray(o.items)) fail('items must be an array');
  let next = 0;
  const items = o.items.map((raw: unknown, i): FlowItem => {
    if (typeof raw !== 'object' || raw === null) fail(`items[${i}] must be an object`);
    const it = raw as Record<string, unknown>;
    if (it.type === 'text') {
      if (typeof it.text !== 'string') fail(`items[${i}].text must be a string`);
      return { type: 'text', text: it.text };
    }
    if (it.type !== 'ink') fail(`items[${i}].type "${String(it.type)}" is unknown`);
    const { first, count, width } = it;
    if (first !== next) fail(`items[${i}].first must be ${next}`);
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) fail(`items[${i}].count must be an integer ≥ 1`);
    if (typeof width !== 'number' || !Number.isFinite(width) || width < 0) fail(`items[${i}].width must be a finite number ≥ 0`);
    if (next + count > strokes.length) fail(`items[${i}] refers past the ${strokes.length} strokes of the .ink`);
    next += count;
    return { type: 'ink', strokes: strokes.slice(first, next), width };
  });
  if (next !== strokes.length) fail(`${strokes.length - next} strokes of the .ink belong to no word`);
  return items;
}
