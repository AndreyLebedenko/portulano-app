// Page model (Р-6.1, Р-6.5): manifest record, (de)serialization and the in-memory
// page with its objects and annotation layer. Links are step 5 and not modelled.

import { decodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';
import { AnnotationLayer } from './annotations';
import { CanvasObject } from './canvasObject';
import { BLOCK_SIZE, MAX_PAGE_SIDE, canPlace, pageBoundsOf } from './growth';
import { newId } from './ids';
import { OBJECT_KINDS, type ObjectRecord } from './pageObject';

export const SCHEMA_VERSION = 1;
export const ANNOTATIONS_REF = 'annotations.ink';
/** Key of the annotation layer's .ink among a page's content entries. */
export const ANNOTATIONS_KEY = 'annotations';

/** Region (version 1.0 reserve, Р-6.12): always empty in MVP. */
export type Region = never;
/** Link record (step 5, Р-6.4): reserved, always empty in schema 1. */
export type LinkRecord = never;

export interface PageManifest {
  schemaVersion: number;
  pageId: string;
  projectId: string;
  title: string;
  bounds: Rect;
  blockSize: number;
  annotationsRef: string;
  objects: ObjectRecord[];
  /** Reserved for links (step 5); always empty. Absent in manifests written before step 2. */
  links: LinkRecord[];
  regions: Region[];
}

/** A page as stored: manifest plus encoded contents by object id (and ANNOTATIONS_KEY). */
export interface StoredPage {
  manifest: PageManifest;
  inks: Map<string, Uint8Array>;
}

export function serializeManifest(m: PageManifest): string {
  return JSON.stringify(m);
}

function fail(msg: string): never {
  throw new Error(`manifest: ${msg}`);
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${what} must be a finite number`);
  return v;
}

function str(v: unknown, what: string): string {
  if (typeof v !== 'string') fail(`${what} must be a string`);
  return v;
}

function rect(v: unknown, what: string): Rect {
  if (typeof v !== 'object' || v === null) fail(`${what} must be an object`);
  const o = v as Record<string, unknown>;
  const r = { x: num(o.x, `${what}.x`), y: num(o.y, `${what}.y`), w: num(o.w, `${what}.w`), h: num(o.h, `${what}.h`) };
  if (r.w < 0 || r.h < 0) fail(`${what} has negative size`);
  return r;
}

function record(v: unknown, i: number): ObjectRecord {
  if (typeof v !== 'object' || v === null) fail(`objects[${i}] must be an object`);
  const o = v as Record<string, unknown>;
  const kind = str(o.kind, `objects[${i}].kind`);
  if (!(OBJECT_KINDS as readonly string[]).includes(kind)) fail(`objects[${i}].kind "${kind}" is unknown`);
  const r: ObjectRecord = {
    id: str(o.id, `objects[${i}].id`),
    kind: kind as ObjectRecord['kind'],
    bounds: rect(o.bounds, `objects[${i}].bounds`),
    z: num(o.z, `objects[${i}].z`),
    updatedAt: num(o.updatedAt, `objects[${i}].updatedAt`),
    contentHash: str(o.contentHash, `objects[${i}].contentHash`),
    inkRef: str(o.inkRef, `objects[${i}].inkRef`),
  };
  if (o.deletedAt !== undefined) r.deletedAt = num(o.deletedAt, `objects[${i}].deletedAt`);
  return r;
}

export function parseManifest(json: string): PageManifest {
  const v: unknown = JSON.parse(json);
  if (typeof v !== 'object' || v === null) fail('not an object');
  const o = v as Record<string, unknown>;
  const schemaVersion = num(o.schemaVersion, 'schemaVersion');
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) fail(`schemaVersion must be an integer ≥ 1, got ${schemaVersion}`);
  if (schemaVersion > SCHEMA_VERSION) fail(`schemaVersion ${schemaVersion} is newer than supported ${SCHEMA_VERSION}`);
  if (!Array.isArray(o.objects)) fail('objects must be an array');
  if (!Array.isArray(o.regions)) fail('regions must be an array');
  if (o.regions.length !== 0) fail('regions must be empty in schema 1');
  // links: added in step 2; older manifests have none.
  if (o.links !== undefined && !Array.isArray(o.links)) fail('links must be an array');
  if (Array.isArray(o.links) && o.links.length !== 0) fail('links must be empty in schema 1');
  const objects = o.objects.map(record);
  const ids = new Set<string>();
  for (const r of objects) {
    if (ids.has(r.id)) fail(`duplicate object id ${r.id}`);
    ids.add(r.id);
  }
  return {
    schemaVersion,
    pageId: str(o.pageId, 'pageId'),
    projectId: str(o.projectId, 'projectId'),
    title: str(o.title, 'title'),
    bounds: rect(o.bounds, 'bounds'),
    blockSize: num(o.blockSize, 'blockSize'),
    annotationsRef: str(o.annotationsRef, 'annotationsRef'),
    objects,
    links: [],
    regions: [],
  };
}

export interface PageInit {
  pageId: string;
  projectId: string;
  title: string;
  blockSize?: number;
  objects?: CanvasObject[];
  annotations?: AnnotationLayer;
}

export class Page {
  readonly schemaVersion = SCHEMA_VERSION;
  readonly pageId: string;
  readonly projectId: string;
  title: string;
  readonly blockSize: number;
  readonly regions: Region[] = [];
  /** All objects including tombstones (deletedAt set). */
  readonly objects: CanvasObject[];
  annotations: AnnotationLayer;
  private sorted: CanvasObject[] | null = null;

  constructor(
    init: PageInit,
    private readonly clock: () => number = Date.now,
    private readonly makeId: () => string = () => newId(),
  ) {
    this.pageId = init.pageId;
    this.projectId = init.projectId;
    this.title = init.title;
    this.blockSize = init.blockSize ?? BLOCK_SIZE;
    this.objects = init.objects ?? [];
    this.annotations = init.annotations ?? new AnnotationLayer();
  }

  /** Live (not deleted) objects in z order, bottom first. */
  get live(): readonly CanvasObject[] {
    if (!this.sorted) this.sorted = this.objects.filter((o) => !o.deleted).sort((a, b) => a.z - b.z);
    return this.sorted;
  }

  /** Call after objects were added/deleted/reordered. */
  invalidate(): void {
    this.sorted = null;
  }

  find(id: string): CanvasObject | undefined {
    return this.objects.find((o) => o.id === id);
  }

  /** Rectangles that define the page bounds: live objects (but `except`) and annotation strokes. */
  contentRects(except?: CanvasObject): Rect[] {
    const rects = this.live.filter((o) => o !== except).map((o) => o.bounds);
    const a = this.annotations.bounds;
    if (a) rects.push(a);
    return rects;
  }

  get bounds(): Rect {
    return pageBoundsOf(this.contentRects(), this.blockSize);
  }

  /** Would content occupying `r` keep the page within the ceiling? */
  canPlace(r: Rect): boolean {
    return canPlace(this.contentRects(), r, this.blockSize, MAX_PAGE_SIDE);
  }

  /** Topmost live object under a page point. */
  hit(p: { x: number; y: number }): CanvasObject | undefined {
    const l = this.live;
    for (let i = l.length - 1; i >= 0; i--) if (l[i]!.hitTest(p)) return l[i];
    return undefined;
  }

  /** New empty canvas; null if it would grow the page past the ceiling. */
  addCanvas(bounds: Rect): CanvasObject | null {
    if (!this.canPlace(bounds)) return null;
    const z = this.objects.reduce((m, o) => Math.max(m, o.z + 1), 0);
    const now = this.clock();
    const obj = new CanvasObject({ id: this.makeId(), bounds, z, updatedAt: now }, this.clock);
    this.objects.push(obj);
    this.invalidate();
    return obj;
  }

  /** Tombstones an object (Р-6.5, Р-8.2): it stays in the manifest with deletedAt. */
  deleteObject(obj: CanvasObject): void {
    obj.markDeleted();
    this.invalidate();
  }

  /** Undo of deleteObject. */
  restoreObject(obj: CanvasObject): void {
    obj.restore();
    this.invalidate();
  }

  toManifest(): PageManifest {
    return {
      schemaVersion: this.schemaVersion,
      pageId: this.pageId,
      projectId: this.projectId,
      title: this.title,
      bounds: this.bounds,
      blockSize: this.blockSize,
      annotationsRef: ANNOTATIONS_REF,
      objects: this.objects.map((o) => o.record()),
      links: [],
      regions: [],
    };
  }

  /** Full stored form (manifest and every content blob). */
  toStored(): StoredPage {
    const inks = new Map<string, Uint8Array>();
    for (const o of this.objects) inks.set(o.id, o.encode());
    inks.set(ANNOTATIONS_KEY, this.annotations.encode());
    return { manifest: this.toManifest(), inks };
  }

  /**
   * Builds a page from its stored form. A content blob that is missing means an
   * empty canvas; one that cannot be decoded makes that object read-only (its bytes
   * are kept, never overwritten). `errors` collects such problems.
   */
  static fromStored(
    s: StoredPage,
    errors: string[] = [],
    clock: () => number = Date.now,
    makeId?: () => string,
    decode: (bytes: Uint8Array) => Stroke[] = decodeInk,
  ): Page {
    const m = s.manifest;
    const objects: CanvasObject[] = [];
    for (const r of m.objects) {
      if (r.kind !== 'canvas') throw new Error(`object kind "${r.kind}" is not supported yet`);
      const bytes = s.inks.get(r.id);
      let strokes: CanvasObject['strokes'] = [];
      let broken: string | undefined;
      if (bytes) {
        try {
          strokes = decode(bytes);
        } catch (e) {
          broken = String(e);
          errors.push(`Блок ${r.id}: не удалось прочитать .ink (${broken})`);
        }
      }
      const init = { id: r.id, bounds: r.bounds, z: r.z, updatedAt: r.updatedAt, strokes, encoded: bytes, broken };
      objects.push(new CanvasObject(r.deletedAt === undefined ? init : { ...init, deletedAt: r.deletedAt }, clock));
    }
    let annotations = new AnnotationLayer();
    const ab = s.inks.get(ANNOTATIONS_KEY);
    if (ab) {
      try {
        annotations = new AnnotationLayer(decode(ab));
      } catch (e) {
        errors.push(`Аннотации: не удалось прочитать .ink (${String(e)})`);
        annotations = new AnnotationLayer([], String(e), ab);
      }
    }
    return new Page(
      { pageId: m.pageId, projectId: m.projectId, title: m.title, blockSize: m.blockSize, objects, annotations },
      clock,
      makeId,
    );
  }
}

