// What the device keeps about the push presentation (step 9.3, Р-9.1) in the `meta` store of IndexedDB:
//  - the show in progress (id, secret, expiry, number of frames sent) — it survives a restart of the PWA
//    and a change of page; the secret stays on this device until the show ends;
//  - the owner key of the relay: pasted once at the first "Начать показ", then not asked again.
// Neither value is ever written to the diagnostics, a toast or a log (showControl.ts has the only reads).

import { MetaKey } from './storage';

export interface StoredShow {
  id: string;
  /** Secret of the show: whoever has it can send frames and end the show. */
  secret: string;
  /** When the relay deletes the show if no frame comes (ms since epoch; moved ahead by each frame). */
  expiresAt: number;
  /** Frames the relay has accepted (the number of the last one). */
  sent: number;
}

/** The part of PageStore this module uses (a fake in tests). */
export interface MetaLike {
  getMeta(key: string): Promise<unknown>;
  putMeta(entries: Record<string, unknown>): Promise<void>;
}

/** A stored value that is not a show (damaged, written by another version) reads as "no show". */
export function parseStoredShow(v: unknown): StoredShow | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id || typeof r.secret !== 'string' || !r.secret) return null;
  if (typeof r.expiresAt !== 'number' || !Number.isFinite(r.expiresAt)) return null;
  const sent = typeof r.sent === 'number' && Number.isInteger(r.sent) && r.sent >= 0 ? r.sent : 0;
  return { id: r.id, secret: r.secret, expiresAt: r.expiresAt, sent };
}

export class ShowStore {
  private meta: Promise<MetaLike> | null = null;

  /** `open` is called once, at the first use (the database is opened lazily). */
  constructor(private readonly open: () => Promise<MetaLike>) {}

  private store(): Promise<MetaLike> {
    return (this.meta ??= this.open());
  }

  async loadShow(): Promise<StoredShow | null> {
    return parseStoredShow(await (await this.store()).getMeta(MetaKey.show));
  }

  /** `null` clears the show. */
  async saveShow(show: StoredShow | null): Promise<void> {
    await (await this.store()).putMeta({ [MetaKey.show]: show });
  }

  async loadKey(): Promise<string | null> {
    const v = await (await this.store()).getMeta(MetaKey.showOwnerKey);
    return typeof v === 'string' && v ? v : null;
  }

  /** `null` forgets the key. */
  async saveKey(key: string | null): Promise<void> {
    await (await this.store()).putMeta({ [MetaKey.showOwnerKey]: key });
  }
}
