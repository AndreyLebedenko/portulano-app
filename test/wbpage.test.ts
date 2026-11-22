import { describe, expect, it } from 'vitest';
import { encodeInk } from '../src/ink/codec';
import type { Stroke } from '../src/ink/stroke';
import { MANIFEST_FILE, THUMB_FILE, WbpageError, readWbpage, writeWbpage } from '../src/format/wbpage';
import { readZip, writeZip } from '../src/format/zip';
import { ANNOTATIONS_KEY, Page, type StoredPage } from '../src/model/page';
import { projectRoot, readText } from '../build/pwaBuild.mjs';
import { DEFLATE_FIXTURE, DEFLATE_WBPAGE_BASE64 } from './fixtures/deflateWbpage';

const enc = new TextEncoder();
const dec = new TextDecoder();
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const stroke = (x: number, n = 3): Stroke => ({
  tool: 0,
  color: 0x1e5bd8ff,
  width: 2,
  quantStep: 1 / 64,
  points: Array.from({ length: n }, (_, i) => ({ x: x + i * 1.37, y: 5 - i * 0.71, pressure: 0.5, tiltX: 10, tiltY: -20, t: i * 8 })),
});

/** Page with a drawn canvas, an empty canvas, a tombstone (with strokes) and annotations. */
function samplePage(): Page {
  let n = 0;
  let t = 1_700_000_000_000;
  const p = new Page({ pageId: 'page-1', projectId: 'proj-1', title: 'Моя страница' }, () => (t += 1000), () => `obj-${n++}`);
  const a = p.addCanvas({ x: 0, y: 0, w: 640, h: 420 })!;
  p.addCanvas({ x: 700, y: 0, w: 320, h: 320 });
  const c = p.addCanvas({ x: -700, y: 500, w: 320, h: 320 })!;
  a.addStroke(stroke(1));
  a.addStroke(stroke(40, 7));
  c.addStroke(stroke(2));
  p.annotations.add(stroke(900));
  p.deleteObject(c);
  return p;
}

const THUMB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

/** export → import → export, as the app does it (the page is rebuilt from the file). */
async function reimport(file: Uint8Array, thumb?: Uint8Array): Promise<{ page: Page; errors: string[]; file: Uint8Array }> {
  const errors: string[] = [];
  const page = Page.fromStored(await readWbpage(file), errors);
  return { page, errors, file: writeWbpage(page.toStored(), thumb) };
}

describe('.wbpage writer', () => {
  it('writes manifest.json, annotations, every object .ink (tombstones too) and thumb.png', async () => {
    const page = samplePage();
    const files = await readZip(writeWbpage(page.toStored(), THUMB));
    expect([...files.keys()]).toEqual([MANIFEST_FILE, 'annotations.ink', 'objects/obj-0.ink', 'objects/obj-1.ink', 'objects/obj-2.ink', THUMB_FILE]);
    expect(JSON.parse(dec.decode(files.get(MANIFEST_FILE)))).toEqual(page.toManifest());
    expect(files.get('objects/obj-0.ink')).toEqual(page.canvas('obj-0')!.encode());
    expect(files.get('objects/obj-2.ink')).toEqual(page.canvas('obj-2')!.encode());
    expect(files.get('annotations.ink')).toEqual(page.annotations.encode());
    expect(files.get(THUMB_FILE)).toEqual(THUMB);
  });

  it('is deterministic: the same page gives the same bytes', () => {
    expect(writeWbpage(samplePage().toStored(), THUMB)).toEqual(writeWbpage(samplePage().toStored(), THUMB));
  });

  it('manifest has links: [] (reserved)', async () => {
    const files = await readZip(writeWbpage(samplePage().toStored()));
    expect(JSON.parse(dec.decode(files.get(MANIFEST_FILE))).links).toEqual([]);
  });
});

describe('.wbpage export → import → export', () => {
  it('gives the same file byte for byte (manifest and every .ink)', async () => {
    const first = writeWbpage(samplePage().toStored(), THUMB);
    const r = await reimport(first, THUMB);
    expect(r.errors).toEqual([]);
    expect(r.file).toEqual(first);
    const a = await readZip(first);
    const b = await readZip(r.file);
    expect(dec.decode(b.get(MANIFEST_FILE))).toBe(dec.decode(a.get(MANIFEST_FILE)));
    for (const [name, bytes] of a) expect(b.get(name), name).toEqual(bytes);
  });

  it('keeps ids, bounds, z, updatedAt and the tombstone', async () => {
    const src = samplePage();
    const { page } = await reimport(writeWbpage(src.toStored()));
    expect(page.pageId).toBe('page-1');
    expect(page.toManifest()).toEqual(src.toManifest());
    const dead = page.canvas('obj-2')!;
    expect(dead.deleted).toBe(true);
    expect(dead.deletedAt).toBe(src.find('obj-2')!.deletedAt);
    expect(dead.strokes).toHaveLength(1); // its content is kept
    expect(page.live.map((o) => o.id)).toEqual(['obj-0', 'obj-1']);
    expect(page.canvas('obj-0')!.strokes).toHaveLength(2);
    expect(page.canvas('obj-0')!.encode()).toEqual(src.canvas('obj-0')!.encode());
    expect(page.annotations.strokes).toHaveLength(1);
  });

  it('a broken .ink makes only its object read-only; its bytes survive the round trip', async () => {
    const stored = samplePage().toStored();
    const garbage = new Uint8Array([0x57, 0x49, 0x4e, 0x4b, 9, 9, 9]);
    stored.inks.set('obj-0', garbage);
    const first = writeWbpage(stored);
    const r = await reimport(first);
    const o = r.page.canvas('obj-0')!;
    expect(o.broken).toBeTruthy();
    expect(r.errors.some((e) => e.includes('obj-0'))).toBe(true);
    expect(r.page.find('obj-1')!.broken).toBeUndefined();
    expect((await readZip(r.file)).get('objects/obj-0.ink')).toEqual(garbage);
  });

  it('a broken annotations .ink: the layer is read-only and its bytes survive the round trip', async () => {
    const stored = samplePage().toStored();
    const garbage = new Uint8Array([0x57, 0x49, 0x4e, 0x4b, 7, 7]);
    stored.inks.set(ANNOTATIONS_KEY, garbage);
    const first = writeWbpage(stored);
    const r = await reimport(first);
    expect(r.page.annotations.broken).toBeTruthy();
    expect(r.errors.some((e) => e.startsWith('Аннотации'))).toBe(true);
    expect((await readZip(r.file)).get('annotations.ink')).toEqual(garbage);
    expect(r.file).toEqual(first);
  });

  it('thumb.png is ignored on read', async () => {
    const s = await readWbpage(writeWbpage(samplePage().toStored(), THUMB));
    expect([...s.inks.keys()].sort()).toEqual([ANNOTATIONS_KEY, 'obj-0', 'obj-1', 'obj-2'].sort());
  });
});

describe('.wbpage reader: compatibility', () => {
  it('reads an archive repacked with deflate; unknown fields and files are ignored', async () => {
    const s = await readWbpage(fromBase64(DEFLATE_WBPAGE_BASE64));
    expect(s.manifest.pageId).toBe(DEFLATE_FIXTURE.pageId);
    expect('futureField' in s.manifest).toBe(false);
    expect(s.manifest.links).toEqual([]);
    expect(s.inks.get(DEFLATE_FIXTURE.liveId)!.length).toBe(59);
    const errors: string[] = [];
    const page = Page.fromStored(s, errors);
    expect(errors).toEqual([]);
    const live = page.canvas(DEFLATE_FIXTURE.liveId)!;
    expect(live.strokes[0]!.points.map((p) => [p.x, p.y])).toEqual([
      [10, 20],
      [10.5, 20],
      [11, 19],
    ]);
    expect(page.find(DEFLATE_FIXTURE.deletedId)!.deleted).toBe(true);
    // The stored hash of the fixture matches what the app computes.
    expect(page.toManifest().objects).toEqual(s.manifest.objects);
  });

  it('reads a manifest without links (written before step 2)', async () => {
    const stored = samplePage().toStored();
    const m = JSON.parse(JSON.stringify(stored.manifest)) as Record<string, unknown>;
    delete m.links;
    const files = await readZip(writeWbpage(stored));
    files.set(MANIFEST_FILE, enc.encode(JSON.stringify(m)));
    const s = await readWbpage(writeZip([...files].map(([name, data]) => ({ name, data }))));
    expect(s.manifest.links).toEqual([]);
  });

  it('a tombstone without its .ink is accepted (empty content)', async () => {
    const files = await readZip(writeWbpage(samplePage().toStored()));
    files.delete('objects/obj-2.ink');
    const s = await readWbpage(writeZip([...files].map(([name, data]) => ({ name, data }))));
    expect(s.inks.has('obj-2')).toBe(false);
    expect(Page.fromStored(s).find('obj-2')!.deleted).toBe(true);
  });
});

describe('.wbpage reader: rejections', () => {
  async function variant(f: (files: Map<string, Uint8Array>) => void): Promise<Uint8Array> {
    const files = await readZip(writeWbpage(samplePage().toStored()));
    f(files);
    return writeZip([...files].map(([name, data]) => ({ name, data })));
  }
  const patchManifest = (p: (m: Record<string, unknown>) => void) =>
    variant((files) => {
      const m = JSON.parse(dec.decode(files.get(MANIFEST_FILE))) as Record<string, unknown>;
      p(m);
      files.set(MANIFEST_FILE, enc.encode(JSON.stringify(m)));
    });

  it('not a zip', async () => {
    await expect(readWbpage(enc.encode('{"schemaVersion":1}'))).rejects.toThrow(WbpageError);
    await expect(readWbpage(enc.encode('{"schemaVersion":1}'))).rejects.toThrow(/не является zip/);
  });

  it('no manifest.json', async () => {
    await expect(readWbpage(await variant((f) => f.delete(MANIFEST_FILE)))).rejects.toThrow(/нет manifest.json/);
  });

  it('manifest.json is not JSON or does not match the schema', async () => {
    await expect(readWbpage(await variant((f) => f.set(MANIFEST_FILE, enc.encode('{oops'))))).rejects.toThrow(/не JSON/);
    await expect(readWbpage(await patchManifest((m) => delete m.pageId))).rejects.toThrow(/не соответствует схеме.*pageId/);
  });

  it('a newer schema version', async () => {
    await expect(readWbpage(await patchManifest((m) => (m.schemaVersion = 2)))).rejects.toThrow(/более новой версией.*схема 2/);
  });

  it('a schema version that is not an integer ≥ 1 (1.5, 0, −3)', async () => {
    for (const v of [1.5, 0, -3]) {
      await expect(readWbpage(await patchManifest((m) => (m.schemaVersion = v))), String(v)).rejects.toThrow(/schemaVersion must be an integer ≥ 1/);
    }
  });

  it('a live object whose .ink is missing; missing annotations', async () => {
    await expect(readWbpage(await variant((f) => f.delete('objects/obj-0.ink')))).rejects.toThrow(/нет файла objects\/obj-0.ink/);
    await expect(readWbpage(await variant((f) => f.delete('annotations.ink')))).rejects.toThrow(/аннотаций/);
  });

  it('an object with the reserved id "annotations"', async () => {
    const file = await patchManifest((m) => {
      const objs = m.objects as Record<string, unknown>[];
      objs[0]!.id = ANNOTATIONS_KEY;
    });
    await expect(readWbpage(file)).rejects.toThrow(/зарезервирован/);
  });

  it('a corrupted .ink byte (CRC)', async () => {
    const file = writeWbpage(samplePage().toStored());
    const name = enc.encode('objects/obj-0.ink');
    // find the local header name, flip the first data byte after it
    let at = -1;
    for (let i = 0; i < file.length - name.length && at < 0; i++) if (name.every((b, k) => file[i + k] === b)) at = i + name.length;
    file[at + 10] ^= 0x01;
    await expect(readWbpage(file)).rejects.toThrow(/CRC/);
  });
});

describe('the page as stored is what the app saves', () => {
  it('a missing blob of a live object is written as an empty .ink', async () => {
    const stored: StoredPage = samplePage().toStored();
    stored.inks.delete('obj-1');
    const files = await readZip(writeWbpage(stored));
    expect(files.get('objects/obj-1.ink')).toEqual(encodeInk([]));
  });
});

describe('docs/wbpage-format.md is in sync with the writer', () => {
  it('documents every manifest field the app writes (page and object, tombstone included)', () => {
    const doc = readText(`${projectRoot()}/docs/wbpage-format.md`);
    const m = samplePage().toManifest();
    const objectKeys = new Set(m.objects.flatMap((o) => Object.keys(o)));
    for (const k of [...Object.keys(m), ...objectKeys]) expect(doc, k).toContain(`| \`${k}\` |`);
    for (const f of [MANIFEST_FILE, THUMB_FILE, 'annotations.ink', 'objects/<id>.ink']) expect(doc).toContain(f);
  });
});
