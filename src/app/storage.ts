// IndexedDB persistence of canvas strokes (К-4, part of М-20): one encoded .ink
// blob per block, keyed by block id.

const DB_NAME = 'idealog-proto';
const DB_VERSION = 1;
const STORE = 'ink';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

export class InkStore {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(): Promise<InkStore> {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    return new InkStore(await req(r));
  }

  async loadAll(): Promise<Map<string, Uint8Array>> {
    const tx = this.db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
    const out = new Map<string, Uint8Array>();
    keys.forEach((k, i) => {
      const v: unknown = values[i];
      // Stored as ArrayBuffer (Safari has had bugs with Blob values in IndexedDB).
      if (typeof k === 'string' && v instanceof ArrayBuffer) out.set(k, new Uint8Array(v));
    });
    return out;
  }

  async save(entries: ReadonlyMap<string, Uint8Array>): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const [id, bytes] of entries) {
      store.put(bytes.slice().buffer, id);
    }
    await done(tx);
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
  }
}

/** Collects changed block ids and flushes them after `delayMs` of quiet, or on demand. */
export class SaveScheduler {
  private readonly pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly delayMs: number,
    private readonly write: (ids: ReadonlySet<string>) => Promise<void>,
    private readonly onError: (e: unknown) => void,
  ) {}

  get hasPending(): boolean {
    return this.pending.size > 0;
  }

  mark(id: string): void {
    this.pending.add(id);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  async flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.size === 0) return;
    const ids = new Set(this.pending);
    this.pending.clear();
    try {
      await this.write(ids);
    } catch (e) {
      for (const id of ids) this.pending.add(id);
      this.onError(e);
    }
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }
}
