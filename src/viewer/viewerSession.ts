// The viewer's side of a show (step 9.3): reads the ribbon from the start, then follows the live channel of
// relayClient.subscribe (it reconnects and polls the list by itself), and tells the model what happens.
// The first reading is done here, not by subscribe, to tell "no such show" from "ended during the show".

import { RelayError, type LiveState, type RelayClient } from '../app/relayClient';
import { ViewerModel } from './viewerModel';

/** The id of a show in the link `view.html#<id>`; null if the hash is not one (the relay's ids are 22 characters of base64url). */
export function parseShowId(hash: string): string | null {
  const id = hash.replace(/^#/, '');
  return /^[A-Za-z0-9_-]{22}$/.test(id) ? id : null;
}

/** Pauses before the next try to read the ribbon while the relay cannot be reached, ms (the last one repeats). */
export const FIRST_READ_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000];

export interface ViewerSessionOptions {
  /** Pause between tries of the first reading (tests give their own). */
  sleep?(ms: number): Promise<void>;
  /** Does the browser have WebSocket? Without it the page only polls the list, and that is its normal way, not a lost connection. */
  hasSocket?: boolean;
}

export class ViewerSession {
  private stopped = false;
  private unsubscribe: (() => void) | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly hasSocket: boolean;

  constructor(
    private readonly client: Pick<RelayClient, 'listFrames' | 'subscribe'>,
    private readonly id: string,
    private readonly model: ViewerModel,
    options: ViewerSessionOptions = {},
  ) {
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.hasSocket = options.hasSocket ?? typeof WebSocket !== 'undefined';
  }

  async start(): Promise<void> {
    const model = this.model;
    model.setStatus('connecting');
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const list = await this.client.listFrames(this.id);
        if (this.stopped) return;
        if (list.ended) return model.notFound();
        model.replace(list.frames);
        break;
      } catch (e) {
        if (this.stopped) return;
        if (e instanceof RelayError && e.kind === 'ended') return model.notFound();
        if (e instanceof RelayError && e.kind === 'not_configured') return model.setStatus('error');
        model.setStatus('offline');
        await this.sleep(FIRST_READ_BACKOFF_MS[Math.min(attempt, FIRST_READ_BACKOFF_MS.length - 1)]!);
      }
    }
    if (this.stopped) return;
    this.unsubscribe = this.client.subscribe(
      this.id,
      {
        onFrame: (f) => model.add(f),
        onEnded: () => model.end(),
        onState: (s: LiveState) => model.setStatus(s === 'live' || (s === 'polling' && !this.hasSocket) ? 'live' : s === 'connecting' ? 'connecting' : 'offline'),
      },
      { since: model.last ?? 0 },
    );
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
