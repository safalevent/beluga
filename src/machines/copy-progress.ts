import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Store } from '../core/store.js';
import { CANCELLED, type Copy, type FileCopies, type TooBig } from './copies.js';

/**
 * A file coming here from another computer or a factory (copies.ts), shown with the other file
 * transfers: its bar, speed and Cancel. A quick one shows nothing, it just opens.
 */

/** How long a fetch takes before it shows. */
export const SHOW_AFTER_MS = 600;
/** How often its bar moves at most. */
const EVERY_MS = 150;

/** What Cancel stops, by the transfer's id. */
const cancels = new Map<string, () => void>();

/** Cancel on a transfer: true when it was one of these. */
export function cancelCopy(id: string): boolean {
  const cancel = cancels.get(id);
  cancel?.();
  return Boolean(cancel);
}

export interface ShownCopy {
  readonly progress: (received: number, total: number) => void;
  /** Ends its row when the fetch does, and answers as it did. */
  readonly until: (got: Promise<Copy | TooBig>) => Promise<Copy | TooBig>;
}

export function showCopy(store: Store, copies: Pick<FileCopies, 'cancel'>, machine: string, from: string, remote: string, now: () => number = Date.now): ShownCopy {
  const id = `copy-${randomUUID()}`;
  const startedAt = now();
  const base = { id, name: path.basename(remote.replace(/\\/g, '/')), from, startedAt };
  let at = { received: 0, total: 0 };
  let shownAt: number | undefined;
  cancels.set(id, () => void copies.cancel(machine, remote));
  return {
    progress: (received, total) => {
      at = { received, total };
      const t = now();
      if (t - startedAt < SHOW_AFTER_MS || received >= total || (shownAt !== undefined && t - shownAt < EVERY_MS)) return;
      shownAt = t;
      store.dispatch({ type: 'transfer', transfer: { ...base, ...at, status: 'active', bytesPerSec: Math.round((received * 1000) / (t - startedAt)) } });
    },
    until: async (got) => {
      const end = (how: { status: 'done' } | { status: 'cancelled' | 'failed'; error: string }): void => {
        if (shownAt !== undefined) store.dispatch({ type: 'transfer', transfer: { ...base, ...at, ...how } });
      };
      try {
        const copy = await got;
        end({ status: 'done' });
        return copy;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        end({ status: error === CANCELLED ? 'cancelled' : 'failed', error });
        throw err;
      } finally {
        cancels.delete(id);
      }
    },
  };
}
