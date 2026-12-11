/**
 * Who your Claude means when it names a person in a peer tool (send_file, ask_agent, list_peer_files…):
 * a display name, an "@name" or a peer id. Someone in the room comes first, then the owner of a
 * worktree a friend shared with you (they may not be in the room: BLG-1246), then a network friend.
 */
import type { PeerInfo } from '../protocol.js';
import { findFriend, handle } from './agent-message.js';
import { type DomainState, peerName } from './store.js';

/** Where the person was found: in the room, as the owner of a worktree shared with you, or as a friend on the network. */
export type PeerWhere = 'room' | 'shared' | 'friend';

export interface ResolvedPeer {
  readonly peerId: string;
  readonly name: string;
  readonly where: PeerWhere;
  /** Set when they are in the room. */
  readonly room?: PeerInfo;
}

export type PeerState = Pick<DomainState, 'peers' | 'self' | 'shared' | 'network'> & Partial<Pick<DomainState, 'sharedProjects' | 'remembered'>>;

interface Named {
  readonly peerId: string;
  readonly name: string;
}

/** One name matches a person by id, by name (any case), or by how it is written after "@". */
export function matches(raw: string, p: Named): boolean {
  const wanted = raw.replace(/^@/, '').toLowerCase();
  if (p.peerId === raw || p.peerId === raw.replace(/^@/, '')) return true;
  if (p.name.trim().toLowerCase() === wanted) return true;
  const h = handle(wanted);
  return h !== '' && handle(p.name) === h;
}

/** Owners of worktrees shared with you who are not in the room (and not you), each once. */
export function sharedOwnersOutsideRoom(state: PeerState, selfId: string): Named[] {
  const inRoom = new Set(state.peers.map((p) => p.peerId));
  const owners = [...new Set((state.shared ?? []).map((w) => w.owner))].filter((id) => id !== selfId && !inRoom.has(id));
  return owners.map((peerId) => ({ peerId, name: peerName(state, peerId) }));
}

/** The person a peer tool names, or undefined when nobody matches. */
export function resolvePeer(state: PeerState, selfId: string, name: string): ResolvedPeer | undefined {
  const raw = name.trim();
  if (!raw) return undefined;
  const room = state.peers.find((p) => matches(raw, p));
  if (room) return { peerId: room.peerId, name: room.name, where: 'room', room };
  const owner = sharedOwnersOutsideRoom(state, selfId).find((o) => matches(raw, o));
  if (owner) return { ...owner, where: 'shared' };
  const friend = findFriend(raw, state.network?.friends ?? []);
  if (friend && friend.peerId !== selfId) return { peerId: friend.peerId, name: friend.name, where: 'friend' };
  return undefined;
}

/** The names a peer tool takes right now: people in the room, then owners of worktrees shared with you. */
export function validPeerNames(state: PeerState, selfId: string): string[] {
  const room = state.peers.filter((p) => p.peerId !== selfId).map((p) => p.name);
  const owners = sharedOwnersOutsideRoom(state, selfId).map((o) => `${o.name} (not in the room)`);
  return [...room, ...owners];
}

/** The error for a name nobody has: it says which names work, so an agent doesn't guess an id. */
export function noPeerMessage(state: PeerState, selfId: string, name: string): string {
  const names = validPeerNames(state, selfId);
  const valid = names.length ? `Valid names: ${names.join(', ')}.` : 'Nobody else is in the room, and no friend shared a worktree with you.';
  return `No peer named "${name}". ${valid} Call list_peers to see them. For a friend on the Beluga network, use ask_person, run_on or get_file (who_can lists them).`;
}
