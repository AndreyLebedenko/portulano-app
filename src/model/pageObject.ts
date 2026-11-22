// Single object interface (Р-6.5, М-5). Index, rendering and serialization work
// through it and do not know concrete kinds. 'canvas' and 'text' are implemented;
// 'link' is reserved (version 1.0 reserve).

import type { Camera, Rect, Vec } from '../view/camera';

export type ObjectKind = 'canvas' | 'text' | 'link';
export const OBJECT_KINDS: readonly ObjectKind[] = ['canvas', 'text', 'link'];

/** manifest.json record of an object (Р-6.5 table). */
export interface ObjectRecord {
  id: string;
  kind: ObjectKind;
  /** In parent coordinates (the page in MVP). */
  bounds: Rect;
  z: number;
  /** ms since epoch, Date.now() at the last edit. */
  updatedAt: number;
  /** ms since epoch; a deleted object stays in the manifest as a tombstone (Р-8.2). */
  deletedAt?: number;
  contentHash: string;
  /** Path of the content file inside .wbpage, e.g. objects/<id>.ink. */
  inkRef: string;
  /** Text block only: path of its flow file, e.g. objects/<id>.flow.json. */
  flowRef?: string;
}

export interface SerializedObject {
  record: ObjectRecord;
  /** Encoded content (.ink: strokes of a canvas, strokes of the words of a text block). */
  ink: Uint8Array;
  /** Text block only: its flow file. */
  flow?: Uint8Array;
}

/** Contribution to the page index (Р-7.1). Canvas has none until recognition. */
export interface IndexFragment {
  objectId: string;
  text: string;
}

/**
 * Level of detail for render(). `cam` maps parent (page) coordinates to screen
 * CSS px; `clip` is the visible screen rectangle (for culling).
 *  - 'vector': draw strokes, culled to `clip`; `inner` is the deep-zoom camera of
 *    a focused canvas (identity outside focus);
 *  - 'preview': draw the raster `preview` scaled to the bounds;
 *  - 'placeholder': background and frame only (preview not built yet).
 */
export interface RenderLod {
  cam: Camera;
  clip: Rect;
  mode: 'vector' | 'preview' | 'placeholder';
  inner?: Camera;
  preview?: CanvasImageSource;
}

export interface PageObject {
  readonly id: string;
  readonly kind: ObjectKind;
  readonly bounds: Rect;
  z: number;
  readonly updatedAt: number;
  readonly deletedAt: number | undefined;
  /** Draws the object; returns the number of primitives (strokes) drawn. */
  render(ctx: CanvasRenderingContext2D, lod: RenderLod): number;
  /** Does a point in parent coordinates hit the object? Deleted objects never hit. */
  hitTest(point: Vec): boolean;
  indexFragments(): IndexFragment[];
  /** Deterministic hash of the encoded content; changes with any content edit. */
  readonly contentHash: string;
  serialize(): SerializedObject;
  /** Tombstone: sets deletedAt (and updatedAt); the record is kept. */
  markDeleted(): void;
  /** Clears deletedAt (undo of a deletion); updates updatedAt. */
  restore(): void;
  /** Moves/resizes the object in parent coordinates; updates updatedAt. */
  setBounds(r: Rect): void;
}

export function inkRefFor(objectId: string): string {
  return `objects/${objectId}.ink`;
}
