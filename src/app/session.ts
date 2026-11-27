// Page sessions: opening the user's page (with the one-time step-0 transfer),
// opening/generating the К-5 test page, and saving edits (debounced, plus
// immediately on visibilitychange/pagehide; manifest and changed .ink in one
// transaction).

import { decodeInk, encodeInk } from '../ink/codec';
import type { Stroke } from '../ink/stroke';
import { CanvasObject } from '../model/canvasObject';
import { flowKey, isFlowKey } from '../model/flowFormat';
import { newId } from '../model/ids';
import { defaultPage, migrateProto, type NewPageParams } from '../model/migrate';
import { ANNOTATIONS_KEY, Page, type StoredPage } from '../model/page';
import { TEST_CANVASES, TEST_GENERATOR_VERSION, TEST_SEED, generateTestCanvas, testCanvasRect } from '../model/testPage';
import { MetaKey, PageStore, SaveScheduler, readProtoDb } from './storage';
import { measureTyped } from './textMetrics';

const SAVE_DEBOUNCE_MS = 800;
const MANIFEST_KEY = '#manifest';
export const USER_PAGE_TITLE = 'Моя страница';
export const TEST_PAGE_TITLE = 'Тестовая страница К-5';

/** Lets the browser render a frame (progress) between portions of work. */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

export class PageSession {
  private readonly saver: SaveScheduler;

  /** `store` null: the page lives only in memory (storage unavailable or unsafe to write). */
  constructor(
    readonly page: Page,
    private readonly store: PageStore | null,
    onError: (e: unknown) => void,
  ) {
    this.saver = new SaveScheduler(SAVE_DEBOUNCE_MS, (ids) => this.write(ids), onError);
  }

  get persistent(): boolean {
    return this.store !== null;
  }

  get hasPending(): boolean {
    return this.saver.hasPending;
  }

  objectChanged(id: string): void {
    this.saver.mark(id);
  }

  annotationsChanged(): void {
    this.saver.mark(ANNOTATIONS_KEY);
  }

  /** Only the manifest changed (e.g. a new empty canvas — its .ink is written too). */
  manifestChanged(): void {
    this.saver.mark(MANIFEST_KEY);
  }

  flush(): Promise<void> {
    return this.saver.flush();
  }

  /** Removes all strokes of blocks (words of text blocks) and annotations (blocks stay) and saves; false if saving failed. */
  async clearStrokes(): Promise<boolean> {
    for (const o of this.page.live) {
      if (o.broken) continue;
      if (o.kind === 'text') {
        if (o.items.length === 0) continue;
        o.setItems([]);
      } else {
        if (o.strokes.length === 0) continue;
        o.setStrokes([]);
      }
      this.objectChanged(o.id);
    }
    if (!this.page.annotations.broken) {
      this.page.annotations.setStrokes([]);
      this.annotationsChanged();
    }
    await this.flush();
    return !this.hasPending;
  }

  private async write(ids: ReadonlySet<string>): Promise<void> {
    if (!this.store) return;
    const inks = new Map<string, Uint8Array>();
    for (const id of ids) {
      if (id === MANIFEST_KEY) continue;
      if (id === ANNOTATIONS_KEY) {
        if (!this.page.annotations.broken) inks.set(id, this.page.annotations.encode());
        continue;
      }
      const o = this.page.find(id);
      if (!o || o.broken) continue;
      inks.set(id, o.encode());
      if (o.kind === 'text') inks.set(flowKey(id), o.encodeFlow());
    }
    await this.store.savePage({ manifest: this.page.toManifest(), inks });
  }
}

/** Decodes the stored blobs one per frame (big pages), then builds the page. */
async function pageFromStoredAsync(s: StoredPage, errors: string[], progress?: (done: number, total: number) => void): Promise<Page> {
  const decoded = new Map<Uint8Array, Stroke[]>();
  const blobs = [...s.inks].filter(([k]) => !isFlowKey(k)).map(([, b]) => b);
  for (let i = 0; i < blobs.length; i++) {
    try {
      decoded.set(blobs[i]!, decodeInk(blobs[i]!));
    } catch {
      /* reported by Page.fromStored */
    }
    if (progress && blobs.length > 4) {
      progress(i + 1, blobs.length);
      await nextFrame();
    }
  }
  return Page.fromStored(s, errors, Date.now, undefined, (b) => decoded.get(b) ?? decodeInk(b), measureTyped);
}

async function ensureMeta(store: PageStore): Promise<{ deviceId: string; projectId: string }> {
  let deviceId = await store.getMeta(MetaKey.deviceId);
  let projectId = await store.getMeta(MetaKey.projectId);
  const put: Record<string, unknown> = {};
  if (typeof deviceId !== 'string') put[MetaKey.deviceId] = deviceId = newId();
  if (typeof projectId !== 'string') put[MetaKey.projectId] = projectId = newId();
  if (Object.keys(put).length) await store.putMeta(put);
  return { deviceId: deviceId as string, projectId: projectId as string };
}

export interface OpenResult {
  session: PageSession;
  deviceId: string;
  /** Human-readable problems (shown in diagnostics). */
  errors: string[];
  /** What happened on this start: 'loaded', 'migrated' (step-0 data transferred), 'created'. */
  origin: 'loaded' | 'migrated' | 'created' | 'memory';
}

function memoryOnly(errors: string[], onError: (e: unknown) => void): OpenResult {
  const params: NewPageParams = { pageId: newId(), projectId: newId(), title: USER_PAGE_TITLE, newId: () => newId(), now: Date.now() };
  return { session: new PageSession(Page.fromStored(defaultPage(params), [], Date.now, undefined, decodeInk, measureTyped), null, onError), deviceId: '—', errors, origin: 'memory' };
}

/**
 * Opens the user's page. First start: transfers the step-0 database if it exists
 * (the old database is kept), otherwise creates a page with one empty canvas.
 * If anything about the transfer fails, nothing is written: the page then lives in
 * memory only, and the transfer is retried on the next start.
 */
export async function openUserPage(onError: (e: unknown) => void): Promise<OpenResult> {
  const errors: string[] = [];
  let store: PageStore;
  try {
    store = await PageStore.open();
  } catch (e) {
    errors.push(`IndexedDB недоступна: ${String(e)}. Изменения не сохраняются.`);
    return memoryOnly(errors, onError);
  }
  try {
    const { deviceId, projectId } = await ensureMeta(store);
    const userPageId = await store.getMeta(MetaKey.userPageId);
    if (typeof userPageId === 'string') {
      const stored = await store.loadPage(userPageId);
      if (!stored) throw new Error(`страница ${userPageId} не найдена в базе`);
      const page = await pageFromStoredAsync(stored, errors);
      return { session: new PageSession(page, store, onError), deviceId, errors, origin: 'loaded' };
    }
    const proto = await readProtoDb();
    const params: NewPageParams = { pageId: newId(), projectId, title: USER_PAGE_TITLE, newId: () => newId(), now: Date.now() };
    const stored = proto ? migrateProto(proto, params) : defaultPage(params);
    const page = Page.fromStored(stored, errors, Date.now, undefined, decodeInk, measureTyped);
    await store.savePage(stored, { [MetaKey.userPageId]: params.pageId, [MetaKey.protoMigrated]: proto !== null });
    return { session: new PageSession(page, store, onError), deviceId, errors, origin: proto ? 'migrated' : 'created' };
  } catch (e) {
    errors.push(`Не удалось открыть страницу: ${String(e)}. Изменения в этой сессии не сохраняются.`);
    return memoryOnly(errors, onError);
  }
}

/**
 * Replaces the user's page with `page` (loaded from a .wbpage: its pageId and object
 * ids are kept). The old page's manifest and blobs are deleted in the same transaction
 * that writes the new one. Throws if the page cannot be stored (nothing is changed then).
 */
export async function replaceUserPage(page: Page, onError: (e: unknown) => void): Promise<PageSession> {
  const store = await PageStore.open();
  const oldId = await store.getMeta(MetaKey.userPageId);
  const testId = await store.getMeta(MetaKey.testPageId);
  if (page.pageId === testId) throw new Error('у страницы в файле тот же pageId, что у тестовой страницы К-5');
  await store.savePage(page.toStored(), { [MetaKey.userPageId]: page.pageId }, typeof oldId === 'string' ? oldId : undefined);
  return new PageSession(page, store, onError);
}

/**
 * Opens the К-5 test page (a separate page; the user's page is not touched).
 * Generated deterministically on first use, one canvas per frame, then stored.
 */
export async function openTestPage(
  onError: (e: unknown) => void,
  progress: (text: string) => void,
): Promise<{ session: PageSession; errors: string[] }> {
  const errors: string[] = [];
  let store: PageStore | null = null;
  try {
    store = await PageStore.open();
  } catch (e) {
    errors.push(`IndexedDB недоступна: ${String(e)}`);
  }
  let outdatedId: string | undefined;
  if (store) {
    try {
      const id = await store.getMeta(MetaKey.testPageId);
      const version = await store.getMeta(MetaKey.testPageVersion);
      if (typeof id === 'string' && version !== TEST_GENERATOR_VERSION) {
        outdatedId = id; // generated by an older generator: regenerate, delete the old one
      } else if (typeof id === 'string') {
        const stored = await store.loadPage(id);
        if (stored) {
          const page = await pageFromStoredAsync(stored, errors, (d, t) => progress(`Загрузка тестовой страницы: ${d} / ${t}`));
          return { session: new PageSession(page, store, onError), errors };
        }
      }
    } catch (e) {
      errors.push(`Тестовая страница не прочиталась, создаю заново: ${String(e)}`);
    }
  }
  const projectId = (await store?.getMeta(MetaKey.projectId).catch(() => undefined)) ?? newId();
  const now = Date.now();
  const objects: CanvasObject[] = [];
  for (let i = 0; i < TEST_CANVASES; i++) {
    progress(`Генерация тестовой страницы: canvas ${i + 1} / ${TEST_CANVASES}`);
    await nextFrame();
    const strokes = generateTestCanvas(TEST_SEED, i);
    objects.push(new CanvasObject({ id: newId(), bounds: testCanvasRect(i), z: i, updatedAt: now, strokes, encoded: encodeInk(strokes) }));
  }
  const page = new Page({ pageId: newId(), projectId: String(projectId), title: TEST_PAGE_TITLE, objects, measure: measureTyped });
  if (store) {
    progress('Сохранение тестовой страницы…');
    await nextFrame();
    try {
      await store.savePage(
        page.toStored(),
        { [MetaKey.testPageId]: page.pageId, [MetaKey.testPageVersion]: TEST_GENERATOR_VERSION },
        outdatedId,
      );
    } catch (e) {
      errors.push(`Тестовая страница не сохранилась: ${String(e)}`);
    }
  }
  return { session: new PageSession(page, store, onError), errors };
}
