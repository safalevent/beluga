/**
 * Synced folders in the shared state (BLG-1313): the friends' folders you linked to a folder of
 * yours and how each is doing, who keeps your synced folders on their Mac, and what moved lately.
 * Browser-safe: types and a reducer only.
 */

/** What a linked folder is doing now. */
export type SyncPhase = 'synced' | 'syncing' | 'offline' | 'paused' | 'error';

/** A friend's folder kept in step with a folder on this Mac. */
export interface SyncLinkView {
  readonly owner: string;
  readonly ownerName: string;
  readonly share: string;
  /** What it's called (its folder's name on their Mac). */
  readonly label: string;
  /** The folder on this Mac it's kept in step with. */
  readonly localRoot: string;
  readonly phase: SyncPhase;
  /** In words, for the error and offline phases ("Bran's Mac is offline"). */
  readonly detail?: string;
  /** When both sides were last the same (epoch ms). */
  readonly lastSynced?: number;
  /** Files still to move in the run going now. */
  readonly pending?: number;
  /** Files in step, after the last run. */
  readonly files?: number;
  /** The folder holds more files than one sync carries: only the first ones are kept in step. */
  readonly truncated?: boolean;
}

/** One thing that moved in a synced folder. */
export interface SyncEvent {
  readonly id: string;
  /** Whose folder (your own id for folders you share). */
  readonly owner: string;
  readonly share: string;
  readonly ts: number;
  /** Who did it, in words ("Bran", "You"). */
  readonly who: string;
  readonly what: 'added' | 'changed' | 'removed' | 'conflict' | 'folder';
  readonly path: string;
  /** Which way it went, seen from this Mac: in (to this Mac), out (from it). */
  readonly dir: 'in' | 'out';
}

/** Someone keeping one of your synced folders on their Mac. */
export interface SyncPeer {
  readonly peerId: string;
  readonly lastSeen: number;
}

export interface SyncSlice {
  readonly syncLinks: readonly SyncLinkView[];
  readonly syncActivity: readonly SyncEvent[];
  /** Your synced folders (by share name): who keeps them in step, and when they last did. */
  readonly syncPeers: Readonly<Record<string, readonly SyncPeer[]>>;
}

export const initialSync: SyncSlice = { syncLinks: [], syncActivity: [], syncPeers: {} };

export type SyncAction =
  | { type: 'sync_links'; links: readonly SyncLinkView[] }
  | { type: 'sync_events'; events: readonly SyncEvent[] }
  | { type: 'sync_peer_seen'; share: string; peerId: string; at: number };

/** Most events kept (the oldest go first). */
export const SYNC_EVENTS_KEPT = 200;

export function reduceSync(state: SyncSlice, action: SyncAction): SyncSlice {
  switch (action.type) {
    case 'sync_links':
      return { ...state, syncLinks: action.links };
    case 'sync_events':
      return action.events.length ? { ...state, syncActivity: [...state.syncActivity, ...action.events].slice(-SYNC_EVENTS_KEPT) } : state;
    case 'sync_peer_seen': {
      const others = (state.syncPeers[action.share] ?? []).filter((p) => p.peerId !== action.peerId);
      return { ...state, syncPeers: { ...state.syncPeers, [action.share]: [...others, { peerId: action.peerId, lastSeen: action.at }] } };
    }
  }
}

/** The key one folder's link and events go by. */
export const syncKey = (owner: string, share: string): string => `${owner}/${share}`;

/** A folder's events, newest first. */
export function eventsOf(state: SyncSlice, owner: string, share: string, max = 30): readonly SyncEvent[] {
  return state.syncActivity.filter((e) => e.owner === owner && e.share === share).slice(-max).reverse();
}
