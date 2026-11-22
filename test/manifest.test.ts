import { describe, expect, it } from 'vitest';
import { decodeInk, encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import { ANNOTATIONS_KEY, Page, parseManifest, serializeManifest, type PageManifest } from '../src/model/page';

const stroke = (x: number): Stroke => ({ tool: 0, color: 0xd62d2dff, width: 2, quantStep: 1 / 16, points: [{ x, y: 5, pressure: 128 / 255, t: 0 }] });

function samplePage(): Page {
  let n = 0;
  const p = new Page({ pageId: 'page-1', projectId: 'proj-1', title: 'Моя страница' }, () => 1234, () => `obj-${n++}`);
  const a = p.addCanvas({ x: 0, y: 0, w: 640, h: 420 })!;
  const b = p.addCanvas({ x: -700, y: 500, w: 320, h: 320 })!;
  a.addStroke(stroke(1));
  b.addStroke(stroke(2));
  p.annotations.add(stroke(900));
  p.deleteObject(b);
  return p;
}

describe('manifest (de)serialization (Р-6.5, Р-2.1)', () => {
  it('page fields, object records, deletedAt and empty regions survive JSON round trip', () => {
    const m = samplePage().toManifest();
    expect(m).toMatchObject({
      schemaVersion: 1,
      pageId: 'page-1',
      projectId: 'proj-1',
      title: 'Моя страница',
      blockSize: 1024,
      annotationsRef: 'annotations.ink',
      regions: [],
    });
    expect(m.bounds).toEqual({ x: 0, y: 0, w: 1024, h: 1024 }); // the deleted block does not count
    expect(m.objects).toHaveLength(2);
    expect(m.objects[1]!.deletedAt).toBe(1234);
    expect('deletedAt' in m.objects[0]!).toBe(false);
    const json = serializeManifest(m);
    expect(JSON.parse(json).regions).toEqual([]);
    expect(parseManifest(json)).toEqual(m);
  });

  it('links are reserved: always an empty array (links are step 5)', () => {
    const m = samplePage().toManifest();
    expect(Object.keys(m).sort()).toEqual(
      ['annotationsRef', 'blockSize', 'bounds', 'links', 'objects', 'pageId', 'projectId', 'regions', 'schemaVersion', 'title'].sort(),
    );
    expect(m.links).toEqual([]);
  });

  it('a manifest written before step 2 (no links) is read with links: []', () => {
    const m = JSON.parse(serializeManifest(samplePage().toManifest())) as Record<string, unknown>;
    delete m.links;
    expect(parseManifest(JSON.stringify(m)).links).toEqual([]);
  });

  it('rejects broken manifests', () => {
    const ok = samplePage().toManifest();
    const bad = (patch: (m: Record<string, unknown>) => void) => {
      const m = JSON.parse(serializeManifest(ok)) as Record<string, unknown>;
      patch(m);
      return () => parseManifest(JSON.stringify(m));
    };
    expect(bad((m) => (m.regions = [{ id: 'r' }]))).toThrow(/regions/);
    expect(bad((m) => delete m.regions)).toThrow(/regions/);
    expect(bad((m) => (m.links = [{ id: 'l' }]))).toThrow(/links/);
    expect(bad((m) => (m.links = 'none'))).toThrow(/links/);
    expect(bad((m) => (m.schemaVersion = 2))).toThrow(/newer/);
    for (const v of [1.5, 0, -3]) expect(bad((m) => (m.schemaVersion = v))).toThrow(/integer ≥ 1/);
    expect(bad((m) => ((m.objects as Record<string, unknown>[])[0]!.kind = 'shape'))).toThrow(/kind/);
    expect(bad((m) => ((m.objects as Record<string, unknown>[])[0]!.bounds = { x: 0, y: 0, w: -1, h: 1 }))).toThrow(/negative/);
    expect(bad((m) => ((m.objects as Record<string, unknown>[])[1]!.id = (m.objects as Record<string, unknown>[])[0]!.id))).toThrow(/duplicate/);
    expect(bad((m) => ((m.objects as Record<string, unknown>[])[1]!.deletedAt = 'yesterday'))).toThrow(/deletedAt/);
    expect(() => parseManifest('[]')).toThrow();
  });

  it('kind text needs flowRef (step 3.1); link is reserved: accepted by the manifest parser', () => {
    const m = JSON.parse(serializeManifest(samplePage().toManifest())) as PageManifest;
    m.objects[0]!.kind = 'text';
    m.objects[1]!.kind = 'link';
    expect(() => parseManifest(JSON.stringify(m))).toThrow(/flowRef/);
    m.objects[0]!.flowRef = 'objects/obj-0.flow.json';
    const back = parseManifest(JSON.stringify(m));
    expect(back.objects.map((o) => o.kind)).toEqual(['text', 'link']);
    expect(back.objects[0]!.flowRef).toBe('objects/obj-0.flow.json');
    expect('flowRef' in back.objects[1]!).toBe(false); // ignored for other kinds
  });
});

describe('Page stored form', () => {
  it('toStored → fromStored keeps objects, tombstones, strokes and annotations', () => {
    const p = samplePage();
    const stored = p.toStored();
    expect([...stored.inks.keys()].sort()).toEqual([ANNOTATIONS_KEY, 'obj-0', 'obj-1']);
    const back = Page.fromStored({ manifest: parseManifest(serializeManifest(stored.manifest)), inks: stored.inks });
    expect(back.toManifest()).toEqual(p.toManifest());
    expect(back.live.map((o) => o.id)).toEqual(['obj-0']);
    expect(back.find('obj-1')!.deletedAt).toBe(1234);
    expect(back.canvas('obj-1')!.strokes).toEqual([stroke(2)]);
    expect(back.annotations.strokes).toEqual([stroke(900)]);
  });

  it('an undecodable .ink: reported, the object is read-only and its bytes are kept for the next save', () => {
    const stored = samplePage().toStored();
    const garbage = new Uint8Array([0xde, 0xad]);
    stored.inks.set('obj-0', garbage);
    const errors: string[] = [];
    const back = Page.fromStored(stored, errors);
    expect(errors).toHaveLength(1);
    expect(back.find('obj-0')!.broken).toBeTruthy();
    expect(back.toStored().inks.get('obj-0')).toBe(garbage);
  });

  it('missing .ink → empty canvas; manifest contentHash of the empty canvas is the hash of the empty .ink', () => {
    const stored = samplePage().toStored();
    stored.inks.delete('obj-0');
    const back = Page.fromStored(stored);
    expect(back.canvas('obj-0')!.strokes).toEqual([]);
    expect(decodeInk(back.canvas('obj-0')!.encode())).toEqual([]);
    expect(back.canvas('obj-0')!.encode()).toEqual(encodeInk([]));
  });
});
