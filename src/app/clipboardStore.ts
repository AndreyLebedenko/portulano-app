// What the device keeps of the application clipboard (step 10.1, Р-10.1): the last record, as one byte
// string (model/clipboard.ts), in the `meta` store of IndexedDB — it survives a restart of the PWA and a
// change of page. No new object store, so the database version stays. A value that is not a record of
// this version (damaged, written by another version) reads as an empty clipboard, never as an error.

import { decodeEntry, encodeEntry, type ClipboardEntry } from '../model/clipboard';
import type { MetaLike } from './showStore';
import { MetaKey } from './storage';

export class ClipboardStore {
  private meta: Promise<MetaLike> | null = null;

  /** `open` is called once, at the first use (the database is opened lazily). */
  constructor(private readonly open: () => Promise<MetaLike>) {}

  private store(): Promise<MetaLike> {
    return (this.meta ??= this.open());
  }

  /** The stored record; null when there is none, it cannot be read or the database is not available. Never throws. */
  async load(): Promise<ClipboardEntry | null> {
    try {
      const v = await (await this.store()).getMeta(MetaKey.clipboard);
      if (v instanceof ArrayBuffer) return decodeEntry(new Uint8Array(v));
      if (v instanceof Uint8Array) return decodeEntry(v);
      return null;
    } catch {
      return null;
    }
  }

  /** Replaces the stored record; throws when it cannot be written (the caller notes it in the diagnostics). */
  async save(entry: ClipboardEntry): Promise<void> {
    await (await this.store()).putMeta({ [MetaKey.clipboard]: encodeEntry(entry).slice().buffer });
  }
}
