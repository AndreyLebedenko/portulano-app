import { describe, expect, it } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import { fnv1a64 } from '../src/model/hash';
import { PROTO_BLOCKS, defaultPage, migrateProto, type NewPageParams } from '../src/model/migrate';
import { ANNOTATIONS_KEY, Page, parseManifest, serializeManifest } from '../src/model/page';
import { generateTestCanvas } from '../src/model/testPage';

function params(): NewPageParams {
  let n = 0;
  return { pageId: 'user-page', projectId: 'proj', title: 'Моя страница', newId: () => `new-${n++}`, now: 42 };
}

describe('step-0 data transfer (Р-1.1, М-20)', () => {
  const proto = new Map([
    ['canvas-1', encodeInk(generateTestCanvas(1, 0, 40))],
    ['canvas-2', encodeInk(generateTestCanvas(2, 0, 3))],
    ['canvas-3', encodeInk(generateTestCanvas(3, 0, 120))],
  ]);

  it('three blocks with the step-0 rectangles', () => {
    const m = migrateProto(proto, params()).manifest;
    expect(m.objects.map((o) => o.bounds)).toEqual([
      { x: 80, y: 80, w: 640, h: 420 },
      { x: 780, y: 120, w: 320, h: 320 },
      { x: 160, y: 580, w: 960, h: 540 },
    ]);
    expect(m.objects.map((o) => o.kind)).toEqual(['canvas', 'canvas', 'canvas']);
    expect(m.objects.map((o) => o.z)).toEqual([0, 1, 2]);
    expect(m.objects.every((o) => o.updatedAt === 42 && o.deletedAt === undefined)).toBe(true);
    expect(m.pageId).toBe('user-page');
    expect(m.bounds).toEqual({ x: 0, y: 0, w: 2048, h: 2048 });
  });

  it('every stroke of every block arrives: same bytes, same decoded strokes, hash of those bytes', () => {
    const s = migrateProto(proto, params());
    PROTO_BLOCKS.forEach((b, i) => {
      const rec = s.manifest.objects[i]!;
      const bytes = s.inks.get(rec.id)!;
      expect(bytes).toEqual(proto.get(b.protoId));
      expect(decodeInk(bytes)).toEqual(decodeInk(proto.get(b.protoId)!));
      expect(rec.contentHash).toBe(fnv1a64(bytes));
    });
    expect(decodeInk(s.inks.get(ANNOTATIONS_KEY)!)).toEqual([]);
  });

  it('the transferred page loads with all strokes (through manifest JSON)', () => {
    const s = migrateProto(proto, params());
    const page = Page.fromStored({ manifest: parseManifest(serializeManifest(s.manifest)), inks: s.inks });
    expect(page.live.map((o) => page.canvas(o.id)!.strokes.length)).toEqual([40, 3, 120]);
    expect(page.canvas(page.live[2]!.id)!.strokes).toEqual(decodeInk(proto.get('canvas-3')!));
  });

  it('the copy is independent of the source buffers', () => {
    const src = new Map([['canvas-1', encodeInk(generateTestCanvas(1, 0, 2))]]);
    const s = migrateProto(src, params());
    const copy = s.inks.get(s.manifest.objects[0]!.id)!;
    src.get('canvas-1')!.fill(0);
    expect(decodeInk(copy)).toHaveLength(2);
  });

  it('a block without stored strokes becomes an empty canvas; unknown keys are ignored', () => {
    const s = migrateProto(new Map([['canvas-2', proto.get('canvas-2')!], ['junk', new Uint8Array([1])]]), params());
    const counts = s.manifest.objects.map((o) => decodeInk(s.inks.get(o.id)!).length);
    expect(counts).toEqual([0, 3, 0]);
    expect(s.inks.size).toBe(4); // three blocks + annotations
  });

  it('new object ids, not the step-0 ones', () => {
    const ids = migrateProto(proto, params()).manifest.objects.map((o) => o.id);
    expect(ids).toEqual(['new-0', 'new-1', 'new-2']);
  });
});

describe('default page', () => {
  it('one empty canvas 640×420 inside the first block', () => {
    const s = defaultPage(params());
    expect(s.manifest.objects).toHaveLength(1);
    expect(s.manifest.objects[0]!.bounds).toEqual({ x: 192, y: 302, w: 640, h: 420 });
    expect(decodeInk(s.inks.get(s.manifest.objects[0]!.id)!)).toEqual([]);
    expect(s.manifest.bounds).toEqual({ x: 0, y: 0, w: 1024, h: 1024 });
  });
});
