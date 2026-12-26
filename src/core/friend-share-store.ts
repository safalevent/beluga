import type { AgentRef } from '../protocol.js';
import type { WsRole } from '../protocol.js';
import { NO_WHALES, type WhaleShares } from './friend-share/whale-model.js';
import type { ForkGrant, ForksSaid } from '../shared/share-levels.js';

/**
 * Sharing with friends over the network (core/friend-share) in the shared state: the projects
 * friends shared with you (one row per project in Projects, kept while they're offline), who you
 * shared your own projects with, the folders friends share with you, and messages waiting for a
 * friend's Mac. Browser-safe: the Mac app and the phone run it.
 */

/** One of a shared project's worktrees, as its owner said. */
export interface SharedWorktree {
  readonly id: string;
  readonly name: string;
  readonly branch?: string;
  /** The owner's agent that runs it (BLG-448). */
  readonly agent?: AgentRef;
}

/** A project a friend shared with you over the network (receiver side). */
export interface SharedProject {
  readonly owner: string;
  readonly ownerName: string;
  readonly id: string;
  readonly name: string;
  /** The project's icon (a small image, base64), when it has one. */
  readonly icon?: { readonly mime: string; readonly data: string };
  readonly role: WsRole;
  readonly worktrees: readonly SharedWorktree[];
  /** The others it's shared with (and their role), as the owner said. */
  readonly members: ReadonlyArray<{ readonly peerId: string; readonly name: string; readonly role: WsRole }>;
  readonly updatedAt: number;
  /** Shared whole: your own copy of it (BLG-258), while it's made and once it's in your Projects. */
  readonly copy?: SharedCopy;
  /** The owner's plain chats (no project folder), each shared on its own: no copy, no fork. */
  readonly chats?: true;
  /** Whether you may fork its worktrees, and with secrets (BLG-1019). Unset: an older Mac, where working there could fork. */
  readonly forks?: ForksSaid;
}

/** Your copy of a project a friend shared whole: where it goes, and how far it got. */
export interface SharedCopy {
  readonly state: 'copying' | 'ready' | 'failed';
  /** Its folder on this Mac. */
  readonly path?: string;
  /** Its id in your Projects, once it's there. */
  readonly projectId?: string;
  readonly error?: string;
}

/**
 * Your fork of a friend's worktree on this Mac (BLG-312): its project being got here first (a
 * clone, or a copy from their Mac), asked for, coming over, made (`wsId`, the worktree of yours it
 * became), or it failed (why).
 */
export interface SharedFork {
  readonly state: 'preparing' | 'asking' | 'copying' | 'ready' | 'failed';
  readonly wsId?: string;
  readonly error?: string;
  /** While copying: bytes of its pack here so far, of all of them (all here: it's being set up). */
  readonly received?: number;
  readonly total?: number;
  /** Files in the pack (uncommitted ones and Scratch), when their Mac said. */
  readonly files?: number;
}

/** Who one of your projects is shared with (owner side): `only` limits it to those worktrees. */
export interface ProjectGrant {
  readonly role: WsRole;
  readonly only?: readonly string[];
  /** They may fork its worktrees to their computer, and with the secrets you ticked (BLG-1019). */
  readonly fork?: ForkGrant;
}

/** A folder a friend shares with you over the network. */
export interface FriendFolder {
  readonly owner: string;
  readonly ownerName: string;
  /** The owner's share name for it (what files are read from). */
  readonly name: string;
  /** What it's called (its folder's name). */
  readonly label: string;
  readonly writable: boolean;
  readonly since: number;
  /** Shared to sync: you may add and remove files, and link it to a folder of yours (BLG-1313). */
  readonly sync?: boolean;
}

/** A friend at the door of one of your chats: they opened its link and ask to be let in (core/friend-share/chat-knock.ts). */
export interface ChatKnock {
  readonly id: string;
  /** The knock's id on their side. */
  readonly theirs: string;
  readonly peerId: string;
  readonly name: string;
  readonly workspaceId: string;
  /** The chat's title, for you: they aren't told it. */
  readonly title: string;
  readonly kind: 'worktree' | 'chat';
  /** They have a part of this project already, with this role: they come in with it. */
  readonly role?: WsRole;
  readonly at: number;
}

/** A knock nobody answered is let go after a day. */
export const KNOCK_TTL_MS = 24 * 3_600_000;

/** A knock of yours on a friend's chat that they haven't answered. */
export interface MyChatKnock {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly workspaceId: string;
  readonly at: number;
}

export const chatKnockWords = (k: Pick<ChatKnock, 'name' | 'title'>): string => `${k.name} is knocking on ${k.title}`;

/** What letting them in shows them, before you say yes. */
export function chatKnockSees(k: Pick<ChatKnock, 'kind' | 'role'>): string {
  const sees = k.kind === 'worktree' ? 'They opened its link. Let in, they see the whole conversation and the worktree’s files.' : 'They opened its link. Let in, they see the whole conversation and its Scratch files.';
  if (k.role) return `${sees} They come in as ${k.role === 'contribute' ? 'an editor, who can also talk to your agent' : 'a viewer'}, as in the rest of this project you share with them.`;
  return `${sees} An editor can also talk to your agent.`;
}

export interface FriendShareSlice {
  readonly sharedProjects: readonly SharedProject[];
  /** Your projects shared with friends: project id → friend → grant. */
  readonly projectShares: Readonly<Record<string, Readonly<Record<string, ProjectGrant>>>>;
  readonly friendFolders: readonly FriendFolder[];
  /** Friends asking to be let in to a chat of yours, and your own knocks on theirs, until answered. */
  readonly chatKnocks: readonly ChatKnock[];
  readonly myChatKnocks: readonly MyChatKnock[];
  /** Whales shared with friends, both ways, with the offers and questions that wait for you. */
  readonly whales: WhaleShares;
  /** Messages for a friend's worktree, by request id: waiting for their Mac, or delivered after waiting. */
  readonly delivery: Readonly<Record<string, 'waiting' | 'delivered'>>;
  /** Forks of friends' worktrees, by their worktree's id. */
  readonly forks: Readonly<Record<string, SharedFork>>;
}

export const initialFriendShare: FriendShareSlice = { sharedProjects: [], projectShares: {}, friendFolders: [], chatKnocks: [], myChatKnocks: [], whales: NO_WHALES, delivery: {}, forks: {} };

export type FriendShareAction =
  | { type: 'fshare_projects'; projects: readonly SharedProject[] }
  | { type: 'fshare_grants'; grants: FriendShareSlice['projectShares'] }
  | { type: 'fshare_folders'; folders: readonly FriendFolder[] }
  | { type: 'fshare_knocks'; knocks: readonly ChatKnock[]; mine: readonly MyChatKnock[] }
  | { type: 'fshare_whales'; whales: WhaleShares }
  | { type: 'fshare_delivery'; id: string; state: 'waiting' | 'delivered' }
  | { type: 'fshare_fork'; id: string; fork: SharedFork };

/** Delivery states kept (the oldest go first). */
const DELIVERY_KEPT = 200;

export function reduceFriendShare(state: FriendShareSlice, action: FriendShareAction): FriendShareSlice {
  switch (action.type) {
    case 'fshare_projects':
      return { ...state, sharedProjects: action.projects };
    case 'fshare_grants':
      return { ...state, projectShares: action.grants };
    case 'fshare_folders':
      return { ...state, friendFolders: action.folders };
    case 'fshare_knocks':
      return { ...state, chatKnocks: action.knocks, myChatKnocks: action.mine };
    case 'fshare_whales':
      return { ...state, whales: action.whales };
    case 'fshare_fork':
      return { ...state, forks: { ...state.forks, [action.id]: action.fork } };
    case 'fshare_delivery': {
      if (state.delivery[action.id] === action.state) return state;
      const { [action.id]: _old, ...rest } = state.delivery;
      const entries = [...Object.entries(rest), [action.id, action.state] as const].slice(-DELIVERY_KEPT);
      return { ...state, delivery: Object.fromEntries(entries) };
    }
  }
}

/** The shared project a worktree belongs to (receiver side). */
export const sharedProjectOf = (state: Pick<FriendShareSlice, 'sharedProjects'>, wsId: string): SharedProject | undefined => state.sharedProjects.find((p) => p.worktrees.some((w) => w.id === wsId));
