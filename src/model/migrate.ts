// Initial pages: transfer of the step-0 prototype data (database `idealog-proto`)
// and the default page. Pure: the caller reads and writes the databases.

import { encodeInk } from '../ink/codec';
import type { Rect } from '../view/camera';
import { fnv1a64 } from './hash';
import { BLOCK_SIZE, pageBoundsOf } from './growth';
import { ANNOTATIONS_KEY, ANNOTATIONS_REF, SCHEMA_VERSION, type PageManifest, type StoredPage } from './page';
import { inkRefFor, type ObjectRecord } from './pageObject';

/** The three step-0 blocks: ids in `idealog-proto` and their rectangles on the page. */
export const PROTO_BLOCKS: readonly { protoId: string; rect: Rect }[] = [
  { protoId: 'canvas-1', rect: { x: 80, y: 80, w: 640, h: 420 } },
  { protoId: 'canvas-2', rect: { x: 780, y: 120, w: 320, h: 320 } },
  { protoId: 'canvas-3', rect: { x: 160, y: 580, w: 960, h: 540 } },
];

/** Size of a new canvas (task 1.1: 640×420). */
export const NEW_CANVAS_W = 640;
export const NEW_CANVAS_H = 420;

export interface NewPageParams {
  pageId: string;
  projectId: string;
  title: string;
  newId: () => string;
  now: number;
}

function storedPage(p: NewPageParams, contents: { rect: Rect; ink: Uint8Array }[]): StoredPage {
  const inks = new Map<string, Uint8Array>();
  const objects: ObjectRecord[] = contents.map((c, z) => {
    const id = p.newId();
    inks.set(id, c.ink);
    return { id, kind: 'canvas', bounds: { ...c.rect }, z, updatedAt: p.now, contentHash: fnv1a64(c.ink), inkRef: inkRefFor(id) };
  });
  inks.set(ANNOTATIONS_KEY, encodeInk([]));
  const manifest: PageManifest = {
    schemaVersion: SCHEMA_VERSION,
    pageId: p.pageId,
    projectId: p.projectId,
    title: p.title,
    bounds: pageBoundsOf(objects.map((o) => o.bounds), BLOCK_SIZE),
    blockSize: BLOCK_SIZE,
    annotationsRef: ANNOTATIONS_REF,
    objects,
    links: [],
    regions: [],
  };
  return { manifest, inks };
}

/**
 * Step-0 data → the user's page: the three blocks with the same rectangles; their
 * .ink bytes are copied VERBATIM (nothing is decoded or re-encoded, so nothing can
 * be lost). A block without stored strokes becomes an empty canvas. Keys other than
 * the three step-0 ids are ignored (step 0 never wrote others).
 */
export function migrateProto(proto: ReadonlyMap<string, Uint8Array>, p: NewPageParams): StoredPage {
  return storedPage(
    p,
    PROTO_BLOCKS.map((b) => ({ rect: b.rect, ink: proto.get(b.protoId)?.slice() ?? encodeInk([]) })),
  );
}

/** A page with one empty canvas, centred in the first page block. */
export function defaultPage(p: NewPageParams): StoredPage {
  const rect = { x: (BLOCK_SIZE - NEW_CANVAS_W) / 2, y: (BLOCK_SIZE - NEW_CANVAS_H) / 2, w: NEW_CANVAS_W, h: NEW_CANVAS_H };
  return storedPage(p, [{ rect, ink: encodeInk([]) }]);
}
