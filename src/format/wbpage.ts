// .wbpage — one page as a zip archive (Р-2.1, М-22). The layout is documented in
// docs/wbpage-format.md; keep the two in sync.
//   manifest.json         — page manifest (Р-6.5), UTF-8 JSON;
//   <annotationsRef>      — .ink of the annotation layer (annotations.ink);
//   <inkRef> per object   — .ink of each object, tombstones included (objects/<id>.ink);
//   <flowRef> per text    — flow of each text block, tombstones included (objects/<id>.flow.json);
//   thumb.png             — optional preview of the page, derived, ignored on read.
// Unknown files and unknown manifest fields are ignored on read.

import { encodeInk } from '../ink/codec';
import { encodeFlow, flowKey, isFlowKey } from '../model/flowFormat';
import { ANNOTATIONS_KEY, SCHEMA_VERSION, parseManifest, type PageManifest, type StoredPage } from '../model/page';
import { readZip, writeZip, ZipError, type ZipEntry } from './zip';

export const WBPAGE_EXT = '.wbpage';
export const MANIFEST_FILE = 'manifest.json';
export const THUMB_FILE = 'thumb.png';
/** Longest side of thumb.png, px. */
export const THUMB_MAX_SIDE = 512;

export class WbpageError extends Error {
  override name = 'WbpageError';
}

const utf8 = new TextEncoder();

/**
 * Archive of a stored page. Deterministic: the same page (and thumb) gives the same
 * bytes. Every object — deleted ones too — gets its .ink at its inkRef (and a text
 * block its flow at its flowRef); a missing blob means an empty block and is written
 * as an empty .ink / empty flow.
 */
export function writeWbpage(page: StoredPage, thumb?: Uint8Array): Uint8Array {
  const m = page.manifest;
  const entries: ZipEntry[] = [{ name: MANIFEST_FILE, data: utf8.encode(JSON.stringify(m, null, 2)) }];
  entries.push({ name: m.annotationsRef, data: page.inks.get(ANNOTATIONS_KEY) ?? encodeInk([]) });
  for (const r of m.objects) {
    entries.push({ name: r.inkRef, data: page.inks.get(r.id) ?? encodeInk([]) });
    if (r.flowRef !== undefined) entries.push({ name: r.flowRef, data: page.inks.get(flowKey(r.id)) ?? encodeFlow([]) });
  }
  if (thumb) entries.push({ name: THUMB_FILE, data: thumb });
  return writeZip(entries);
}

/**
 * Reads an archive into a stored page (blobs by object id and ANNOTATIONS_KEY).
 * Rejects with WbpageError: not a zip / broken zip (CRC, sizes), no manifest, a newer
 * schema, an invalid manifest, a missing .ink (or flow of a text block) of a live
 * object or a missing .ink of the annotations. The contents are NOT decoded here: an
 * undecodable one makes only its object read-only when the page is built (Page.fromStored).
 */
export async function readWbpage(bytes: Uint8Array): Promise<StoredPage> {
  let files: Map<string, Uint8Array>;
  try {
    files = await readZip(bytes);
  } catch (e) {
    throw new WbpageError(e instanceof ZipError ? e.message : `не удалось прочитать архив: ${String(e)}`);
  }
  const mf = files.get(MANIFEST_FILE);
  if (!mf) throw new WbpageError(`в архиве нет ${MANIFEST_FILE}`);
  let json: string;
  let raw: unknown;
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(mf);
    raw = JSON.parse(json);
  } catch (e) {
    throw new WbpageError(`${MANIFEST_FILE} — не JSON: ${String(e)}`);
  }
  const version = (raw as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof version === 'number' && Number.isInteger(version) && version > SCHEMA_VERSION) {
    throw new WbpageError(`файл записан более новой версией формата (схема ${version}), поддерживается схема ${SCHEMA_VERSION}`);
  }
  let manifest: PageManifest;
  try {
    manifest = parseManifest(json);
  } catch (e) {
    throw new WbpageError(`${MANIFEST_FILE} не соответствует схеме: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (manifest.objects.some((r) => r.id === ANNOTATIONS_KEY)) throw new WbpageError(`id объекта "${ANNOTATIONS_KEY}" зарезервирован`);
  const flowLike = manifest.objects.find((r) => isFlowKey(r.id));
  if (flowLike) throw new WbpageError(`id объекта "${flowLike.id}" недопустим: окончание .flow зарезервировано`);
  const inks = new Map<string, Uint8Array>();
  const ann = files.get(manifest.annotationsRef);
  if (!ann) throw new WbpageError(`в архиве нет файла аннотаций ${manifest.annotationsRef}`);
  inks.set(ANNOTATIONS_KEY, ann);
  for (const r of manifest.objects) {
    const ink = files.get(r.inkRef);
    if (ink) inks.set(r.id, ink);
    else if (r.deletedAt === undefined) throw new WbpageError(`в архиве нет файла ${r.inkRef} объекта ${r.id}`);
    if (r.flowRef === undefined) continue;
    const flow = files.get(r.flowRef);
    if (flow) inks.set(flowKey(r.id), flow);
    else if (r.deletedAt === undefined) throw new WbpageError(`в архиве нет файла ${r.flowRef} объекта ${r.id}`);
  }
  return { manifest, inks };
}
