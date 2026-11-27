// Revival of an object from its stored form (record + .ink + flow), by kind. Used by
// Page.fromStored (opening a page) and by the clipboard (pasting a block): one path
// for both, and no code outside this file knows which kinds exist (Р-6.5, Р-10.1). A new
// kind of object is added by registering its reviver here, nothing else changes.

import { decodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import { CanvasObject } from './canvasObject';
import { parseFlow } from './flowFormat';
import type { Block } from './page';
import type { ObjectRecord } from './pageObject';
import { approxTextWidth, type MeasureText } from './textFlow';
import { TextObject } from './textObject';

/** Encoded content of an object: its .ink and (a text block) its flow. A missing blob means an empty object. */
export interface ObjectBlobs {
  ink?: Uint8Array;
  flow?: Uint8Array;
}

export interface ReviveEnv {
  /** Problems found while reading (an undecodable blob makes the object read-only; the problem is listed here). */
  errors: string[];
  clock: () => number;
  decode: (bytes: Uint8Array) => Stroke[];
  measure: MeasureText;
}

export const defaultReviveEnv = (): ReviveEnv => ({ errors: [], clock: Date.now, decode: decodeInk, measure: approxTextWidth });

/** Builds the object of `record` from its blobs; keeps the bytes as they are (the hash and the next save are the same). */
export type ObjectReviver = (record: ObjectRecord, blobs: ObjectBlobs, env: ReviveEnv) => Block;

const revivers = new Map<string, ObjectReviver>();

/** Registers (or replaces) the reviver of a kind. */
export function registerObjectKind(kind: string, reviver: ObjectReviver): void {
  revivers.set(kind, reviver);
}

/** Removes a kind (tests that register an extra kind clean up after themselves). */
export function unregisterObjectKind(kind: string): void {
  revivers.delete(kind);
}

export function reviveObject(record: ObjectRecord, blobs: ObjectBlobs, env: ReviveEnv = defaultReviveEnv()): Block {
  const f = revivers.get(record.kind);
  if (!f) throw new Error(`object kind "${record.kind}" is not supported yet`);
  return f(record, blobs, env);
}

function withDeleted<T extends object>(init: T, r: ObjectRecord): T & { deletedAt?: number } {
  return r.deletedAt === undefined ? init : { ...init, deletedAt: r.deletedAt };
}

registerObjectKind('canvas', (r, blobs, env) => {
  let strokes: CanvasObject['strokes'] = [];
  let broken: string | undefined;
  if (blobs.ink) {
    try {
      strokes = env.decode(blobs.ink);
    } catch (e) {
      broken = String(e);
      env.errors.push(`Блок ${r.id}: не удалось прочитать .ink (${broken})`);
    }
  }
  const init = { id: r.id, bounds: r.bounds, z: r.z, updatedAt: r.updatedAt, strokes, encoded: blobs.ink, broken };
  return new CanvasObject(withDeleted(init, r), env.clock);
});

/**
 * A text block from its stored .ink and flow. Both missing: an empty block. Either
 * undecodable, or the two not matching: read-only, both byte strings kept.
 */
registerObjectKind('text', (r, blobs, env) => {
  const base = { id: r.id, bounds: r.bounds, z: r.z, updatedAt: r.updatedAt, encodedInk: blobs.ink, encodedFlow: blobs.flow };
  const init = withDeleted(base, r);
  if (!blobs.ink && !blobs.flow) return new TextObject(init, env.clock, env.measure);
  try {
    const items = parseFlow(blobs.flow ?? new Uint8Array(), blobs.ink ? env.decode(blobs.ink) : []);
    return new TextObject({ ...init, items }, env.clock, env.measure);
  } catch (e) {
    env.errors.push(`Текстовый блок ${r.id}: не удалось прочитать содержимое (${String(e)})`);
    return new TextObject({ ...init, broken: String(e) }, env.clock, env.measure);
  }
});
