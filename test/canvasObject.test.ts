import { describe, expect, it } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import { CanvasObject } from '../src/model/canvasObject';
import { fnv1a64 } from '../src/model/hash';
import type { PageObject, RenderLod } from '../src/model/pageObject';
import { generateTestCanvas } from '../src/model/testPage';

const stroke = (x: number, y = 10, w = 2): Stroke => ({
  tool: 0,
  color: 0x1d1d1fff,
  width: w,
  quantStep: 1 / 16,
  points: [
    { x, y, pressure: 128 / 255, t: 0 },
    { x: x + 5, y: y + 5, pressure: 153 / 255, t: 8 },
  ],
});

function clock(start = 1000) {
  let t = start;
  const f = () => t;
  f.set = (v: number) => (t = v);
  return f;
}

const make = (c = clock(), strokes: Stroke[] = []) =>
  new CanvasObject({ id: 'obj-1', bounds: { x: 100, y: 50, w: 640, h: 420 }, z: 3, updatedAt: 500, strokes }, c);

/** Records the names of the 2D context methods the object calls (property writes are ignored). */
function mockCtx() {
  const calls: string[] = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, k) => (typeof k === 'string' ? () => void calls.push(k) : undefined),
      set: () => true,
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe('CanvasObject implements PageObject (Р-6.5, М-5)', () => {
  it('identity, kind, bounds in parent coordinates, z', () => {
    const o: PageObject = make();
    expect(o.id).toBe('obj-1');
    expect(o.kind).toBe('canvas');
    expect(o.bounds).toEqual({ x: 100, y: 50, w: 640, h: 420 });
    expect(o.z).toBe(3);
    expect(o.updatedAt).toBe(500);
    expect(o.deletedAt).toBeUndefined();
  });

  it('hitTest: inside and on the edge hit, outside does not, a deleted object never hits', () => {
    const o = make();
    expect(o.hitTest({ x: 100, y: 50 })).toBe(true);
    expect(o.hitTest({ x: 740, y: 470 })).toBe(true);
    expect(o.hitTest({ x: 99, y: 60 })).toBe(false);
    expect(o.hitTest({ x: 400, y: 471 })).toBe(false);
    o.markDeleted();
    expect(o.hitTest({ x: 300, y: 200 })).toBe(false);
  });

  it('indexFragments is empty for canvas (index — step 6)', () => {
    expect(make().indexFragments()).toEqual([]);
  });

  it('contentHash = FNV-1a 64 of the encoded .ink', () => {
    const o = make(clock(), [stroke(1), stroke(2)]);
    expect(o.contentHash).toBe(fnv1a64(encodeInk([stroke(1), stroke(2)])));
    expect(o.contentHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('contentHash does not change without edits and is equal for equal content', () => {
    const o = make(clock(), [stroke(1)]);
    const h = o.contentHash;
    o.encode();
    o.hitTest({ x: 0, y: 0 });
    expect(o.contentHash).toBe(h);
    expect(make(clock(), [stroke(1)]).contentHash).toBe(h);
  });

  it('contentHash changes on every content edit (add, erase, clear)', () => {
    const o = make();
    const seen = new Set([o.contentHash]);
    o.addStroke(stroke(1));
    seen.add(o.contentHash);
    o.addStroke(stroke(1, 10, 4)); // only the width differs
    seen.add(o.contentHash);
    o.setStrokes([o.strokes[1]!]);
    seen.add(o.contentHash);
    o.setStrokes([]);
    expect(seen.size).toBe(4);
    expect(o.contentHash).toBe([...seen][0]); // empty again → hash of the empty .ink
  });

  it('updatedAt = clock at every edit; markDeleted sets deletedAt and keeps the content', () => {
    const c = clock(1000);
    const o = make(c);
    c.set(2000);
    o.addStroke(stroke(1));
    expect(o.updatedAt).toBe(2000);
    c.set(3000);
    o.setStrokes([]);
    expect(o.updatedAt).toBe(3000);
    o.addStroke(stroke(5));
    c.set(4000);
    o.markDeleted();
    expect(o.deletedAt).toBe(4000);
    expect(o.updatedAt).toBe(4000);
    expect(o.strokes).toHaveLength(1);
  });

  it('serialize: manifest record (Р-6.5 fields) and the .ink that decodes to the strokes', () => {
    const o = make(clock(), [stroke(1), stroke(30)]);
    const { record, ink } = o.serialize();
    expect(record).toEqual({
      id: 'obj-1',
      kind: 'canvas',
      bounds: { x: 100, y: 50, w: 640, h: 420 },
      z: 3,
      updatedAt: 500,
      contentHash: o.contentHash,
      inkRef: 'objects/obj-1.ink',
    });
    expect('deletedAt' in record).toBe(false);
    expect(decodeInk(ink)).toEqual([stroke(1), stroke(30)]);
    o.markDeleted();
    expect(o.serialize().record.deletedAt).toBe(o.deletedAt);
  });

  it('a stroke list snapshot taken before an edit stays unchanged (previews build from snapshots)', () => {
    const o = make(clock(), [stroke(1)]);
    const snap = o.strokes;
    o.addStroke(stroke(2));
    expect(snap).toHaveLength(1);
    expect(o.strokes).toHaveLength(2);
  });

  it('a broken object (undecodable .ink) is read-only and serializes its original bytes', () => {
    const bad = new Uint8Array([1, 2, 3]);
    const o = new CanvasObject({ id: 'b', bounds: { x: 0, y: 0, w: 10, h: 10 }, z: 0, updatedAt: 1, encoded: bad, broken: 'bad magic' });
    expect(() => o.addStroke(stroke(1))).toThrow(/read-only/);
    expect(o.serialize().ink).toBe(bad);
  });

  it('encode(decode(bytes)) is byte-identical, so seeding the hash from loaded bytes is sound', () => {
    const bytes = encodeInk(generateTestCanvas(7, 0, 50));
    expect(encodeInk(decodeInk(bytes))).toEqual(bytes);
  });

  it('render: placeholder without a bitmap, preview draws the bitmap, vector draws only visible strokes', () => {
    const cam = { x: 0, y: 0, scale: 1 };
    const clip = { x: 0, y: 0, w: 1000, h: 1000 };
    // One stroke inside the visible part, one far right of it (block is wider than the clip).
    const o = new CanvasObject({
      id: 'r',
      bounds: { x: 0, y: 0, w: 3000, h: 100 },
      z: 0,
      updatedAt: 0,
      strokes: [stroke(10), stroke(2500)],
    });
    const lod = (l: Partial<RenderLod>): RenderLod => ({ cam, clip, mode: 'placeholder', ...l });

    const p = mockCtx();
    expect(o.render(p.ctx, lod({ mode: 'preview' }))).toBe(0); // preview requested but none: placeholder
    expect(p.calls).not.toContain('drawImage');
    expect(p.calls).not.toContain('fill');

    const b = mockCtx();
    o.render(b.ctx, lod({ mode: 'preview', preview: {} as CanvasImageSource }));
    expect(b.calls).toContain('drawImage');

    const v = mockCtx();
    expect(o.render(v.ctx, lod({ mode: 'vector' }))).toBe(1);
    expect(v.calls.filter((c) => c === 'fill')).toHaveLength(1);

    const off = mockCtx();
    expect(o.render(off.ctx, { cam: { x: 5000, y: 0, scale: 1 }, clip, mode: 'vector' })).toBe(0);
    expect(off.calls).toHaveLength(0); // completely outside the screen: nothing at all
  });
});
