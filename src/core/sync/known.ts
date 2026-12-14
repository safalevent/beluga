import { type DomainState, peerName } from '../store.js';

/** A friend's folder you can see now (BLG-1313). Browser-safe. */
export interface KnownFolder {
  readonly owner: string;
  readonly ownerName: string;
  readonly share: string;
  readonly label: string;
  /** Shared to sync: you may add and remove files, and link it to a folder of yours. */
  readonly sync: boolean;
}

/**
 * Every friend's folder you can see now, once each: shared over the network, in the room (with
 * everyone), or offered to just you. Worktrees aren't folders here.
 */
export function knownFolders(state: Pick<DomainState, 'friendFolders' | 'peers' | 'offers' | 'network'>, selfId: string): KnownFolder[] {
  const name = (id: string): string => peerName(state as DomainState, id);
  const all: KnownFolder[] = [
    ...state.friendFolders.map((f) => ({ owner: f.owner, ownerName: f.ownerName, share: f.name, label: f.label, sync: Boolean(f.sync) })),
    ...state.peers.filter((p) => p.peerId !== selfId).flatMap((p) => p.shares.map((s) => ({ owner: p.peerId, ownerName: p.name, share: s.name, label: s.name.replace(/_/g, ' '), sync: Boolean(s.sync) }))),
    ...state.offers.map((o) => ({ owner: o.owner, ownerName: name(o.owner), share: o.name, label: o.name.replace(/_/g, ' '), sync: Boolean(o.sync) })),
  ];
  const seen = new Set<string>();
  return all.filter((f) => !seen.has(`${f.owner}/${f.share}`) && Boolean(seen.add(`${f.owner}/${f.share}`)));
}
