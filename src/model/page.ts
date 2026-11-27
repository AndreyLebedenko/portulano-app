// Page model (Р-6.1, Р-6.5): manifest record, (de)serialization and the in-memory
// page with its objects (canvas and text blocks) and annotation layer. Links are
// step 5 and not modelled.

import { decodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import type { Rect } from '../view/camera';
import { AnnotationLayer } from './annotations';
import { CanvasObject } from './canvasObject';
import { flowKey, parseFlow } from './flowFormat';
import { BLOCK_SIZE, MAX_PAGE_SIDE, canPlace, pageBoundsOf } from './growth';
import { newId } from './ids';
import { OBJECT_KINDS, type ObjectRecord } from './pageObject';
import { NEW_TEXT_W, approxTextWidth, heightForLines, type MeasureText } from './textFlow';
import { TextObject } from './textObject';

/** A block on the page. */
export type Block = CanvasObject | TextObject;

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

/**
 * A page as stored: manifest plus encoded contents — the .ink by object id (and
 * ANNOTATIONS_KEY), the flow of a text block by flowKey(id).
 */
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
  if (kind === 'text') r.flowRef = str(o.flowRef, `objects[${i}].flowRef`);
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
  objects?: Block[];
  annotations?: AnnotationLayer;
  /** Width of a typed word in page units (the app measures with canvas); text blocks of this page use it. */
  measure?: MeasureText;
}

export class Page {
  readonly schemaVersion = SCHEMA_VERSION;
  readonly pageId: string;
  readonly projectId: string;
  title: string;
  readonly blockSize: number;
  readonly regions: Region[] = [];
  /** All objects including tombstones (deletedAt set). */
  readonly objects: Block[];
  annotations: AnnotationLayer;
  /** Measure of typed words: for the text blocks created on this page (the loaded ones got it from fromStored). */
  readonly measure: MeasureText;
  private sorted: Block[] | null = null;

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
    this.measure = init.measure ?? approxTextWidth;
  }

  /** Live (not deleted) objects in z order, bottom first. */
  get live(): readonly Block[] {
    if (!this.sorted) this.sorted = this.objects.filter((o) => !o.deleted).sort((a, b) => a.z - b.z);
    return this.sorted;
  }

  /** Call after objects were added/deleted/reordered. */
  invalidate(): void {
    this.sorted = null;
  }

  find(id: string): Block | undefined {
    return this.objects.find((o) => o.id === id);
  }

  /** The canvas block with this id (undefined for a text block or none). */
  canvas(id: string): CanvasObject | undefined {
    const o = this.find(id);
    return o?.kind === 'canvas' ? o : undefined;
  }

  /** Rectangles that define the page bounds: live objects (but `except`) and annotation strokes. */
  contentRects(except?: Block): Rect[] {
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
  hit(p: { x: number; y: number }): Block | undefined {
    const l = this.live;
    for (let i = l.length - 1; i >= 0; i--) if (l[i]!.hitTest(p)) return l[i];
    return undefined;
  }

  private nextZ(): number {
    return this.objects.reduce((m, o) => Math.max(m, o.z + 1), 0);
  }

  /** New empty canvas; null if it would grow the page past the ceiling. */
  addCanvas(bounds: Rect): CanvasObject | null {
    if (!this.canPlace(bounds)) return null;
    const obj = new CanvasObject({ id: this.makeId(), bounds, z: this.nextZ(), updatedAt: this.clock() }, this.clock);
    this.objects.push(obj);
    this.invalidate();
    return obj;
  }

  /**
   * New empty text block with its top-left corner at `at`: `w` wide, one line high;
   * null if it would grow the page past the ceiling.
   */
  addText(at: { x: number; y: number }, w = NEW_TEXT_W): TextObject | null {
    const rect = { x: at.x, y: at.y, w, h: heightForLines(1) };
    if (!this.canPlace(rect)) return null;
    const obj = new TextObject({ id: this.makeId(), bounds: rect, z: this.nextZ(), updatedAt: this.clock() }, this.clock, this.measure);
    this.objects.push(obj);
    this.invalidate();
    return obj;
  }

  /** Tombstones an object (Р-6.5, Р-8.2): it stays in the manifest with deletedAt. */
  deleteObject(obj: Block): void {
    obj.markDeleted();
    this.invalidate();
  }

  /** Undo of deleteObject. */
  restoreObject(obj: Block): void {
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
    for (const o of this.objects) {
      inks.set(o.id, o.encode());
      if (o.kind === 'text') inks.set(flowKey(o.id), o.encodeFlow());
    }
    inks.set(ANNOTATIONS_KEY, this.annotations.encode());
    return { manifest: this.toManifest(), inks };
  }

  /**
   * Builds a page from its stored form. A content blob that is missing means an
   * empty block; one that cannot be decoded makes that object read-only (its bytes
   * are kept, never overwritten). `errors` collects such problems.
   */
  static fromStored(
    s: StoredPage,
    errors: string[] = [],
    clock: () => number = Date.now,
    makeId?: () => string,
    decode: (bytes: Uint8Array) => Stroke[] = decodeInk,
    measure: MeasureText = approxTextWidth,
  ): Page {
    const m = s.manifest;
    const objects: Block[] = [];
    for (const r of m.objects) {
      if (r.kind === 'text') {
        objects.push(textFromStored(r, s, errors, clock, decode, measure));
        continue;
      }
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
      { pageId: m.pageId, projectId: m.projectId, title: m.title, blockSize: m.blockSize, objects, annotations, measure },
      clock,
      makeId,
    );
  }
}


/**
 * A text block from its stored .ink and flow. Both missing: an empty block. Either
 * undecodable, or the two not matching: read-only, both byte strings kept.
 */
function textFromStored(r: ObjectRecord, s: StoredPage, errors: string[], clock: () => number, decode: (bytes: Uint8Array) => Stroke[], measure: MeasureText): TextObject {
  const ink = s.inks.get(r.id);
  const flow = s.inks.get(flowKey(r.id));
  const base = { id: r.id, bounds: r.bounds, z: r.z, updatedAt: r.updatedAt, encodedInk: ink, encodedFlow: flow };
  const init = r.deletedAt === undefined ? base : { ...base, deletedAt: r.deletedAt };
  if (!ink && !flow) return new TextObject(init, clock, measure);
  try {
    const items = parseFlow(flow ?? new Uint8Array(), ink ? decode(ink) : []);
    return new TextObject({ ...init, items }, clock, measure);
  } catch (e) {
    errors.push(`Текстовый блок ${r.id}: не удалось прочитать содержимое (${String(e)})`);
    return new TextObject({ ...init, broken: String(e) }, clock, measure);
  }
}
