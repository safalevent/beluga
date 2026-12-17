import type { BelugaInfo, Feature } from '../../net/mesh/features.js';
import type { GitHubRepo } from '../../workspaces/github.js';
import type { NoticeEvent } from '../notify.js';
import type { Action, Store } from '../store.js';
import type { TeamSatellite } from './account.js';
import type { TeamOffer, TeamState } from './model.js';
import type { TeamMsg } from './protocol.js';

/** The team service's shapes (service.ts). */

/** What the service needs from the mesh node (net/mesh/mesh.ts). */
export interface TeamMesh {
  readonly peerId: string;
  isFriend(peerId: string): boolean;
  isLinked(peerId: string): boolean;
  nameFor(peerId: string): string;
  belugaOf(peerId: string): BelugaInfo | undefined;
  sendTeam(peerId: string, payload: unknown): boolean;
  /** Mail what still waits before this Mac leaves the network. */
  onLeaving?(fn: () => Promise<unknown>): () => void;
  /** Leave a frame in their mailbox (BLG-272; none: no mailbox). */
  mail?(peerId: string, t: 'team', payload: unknown): Promise<boolean>;
  /** How long a frame waits for their link before it's mailed (undefined: no mailbox). */
  readonly mailAfterMs?: number | undefined;
  offer(features: readonly Feature[], on: boolean): void;
  /** A one-time friend invitation only `for` can use (a friend request to a teammate, BLG-510). */
  createInvite?(opts: { ttlMs?: number; for?: string }): Promise<{ readonly id: string; readonly link: string; readonly expiresAt: number }>;
  on(event: 'team', fn: (from: string, payload: unknown) => void): unknown;
  on(event: 'link', fn: (peerId: string) => void): unknown;
  off(event: 'team', fn: (from: string, payload: unknown) => void): unknown;
  off(event: 'link', fn: (peerId: string) => void): unknown;
}

export interface TeamDeps {
  readonly store: Store;
  readonly mesh: TeamMesh;
  /** Where its files live (normally ~/.beluga); null: memory only (tests). */
  readonly dir: string | null;
  /** A project's GitHub repository, from its origin remote. */
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  /** A Plastic project's repository as a key and a name (none: not a Plastic project). */
  readonly plasticOf?: (projectId: string) => Promise<{ readonly key: string; readonly label: string } | undefined>;
  readonly notify?: (e: NoticeEvent) => void;
  readonly toast?: (text: string, level: 'info' | 'success' | 'warn' | 'error') => void;
  /** Someone on a team of yours asked to be friends (BLG-510): shown like a friend request from a room. */
  readonly onFriendAsk?: (ask: { readonly from: string; readonly name: string; readonly link: string; readonly expiresAt: number; readonly via: string }) => void;
  readonly now?: () => number;
  /** This computer's id among your devices (BLG-1476). None: team-ups are this computer's alone (tests, the demo). */
  readonly here?: string;
  /**
   * Another computer of yours is you on the network (BLG-1476): this one runs only its own projects'
   * parts, and the links, roster and offers are the hub's (account.ts). Its mesh is this too.
   */
  readonly satellite?: TeamSatellite;
}


/** One pair of teammates on one project: the id both Macs use for it. */
export interface TeamLink {
  readonly id: string;
  readonly peerId: string;
  /** The project, keyed as this computer keys it: its id here, or `<computer>:<id>` on another computer of yours (account.ts, BLG-1476). */
  readonly projectId: string;
  /** Which computer of yours has the project (none: this one, as links from before said). */
  readonly machine?: string;
  /** Their project's name on their Mac (their Claude's requests name it). */
  readonly theirProject: string;
  readonly since: number;
}

export interface OfferRec {
  readonly peerId: string;
  readonly projectId: string;
  readonly state: TeamOffer['state'];
  readonly at: number;
  /** Asked (yours) or invited (theirs): the link id it would become. */
  readonly link?: string;
  readonly theirProject?: string;
  /** Not now: hidden until they ask. */
  readonly dismissed?: boolean;
  /** Who their invite said is on the team already. */
  readonly team?: readonly string[];
  /** Two friends already on one team, linked by themselves (never shown as an offer). */
  readonly auto?: boolean;
}

/** What other parts of team boards add to the state, and hear about links (board-sync.ts, plan-share.ts). */
export interface TeamPart {
  /** A link formed (or was there at start): catch up with that teammate. */
  joined?(link: TeamLink, fresh: boolean): void;
  /** A link went (someone left). */
  left?(link: TeamLink): void;
  /** A teammate's Mac came online. */
  linkUp?(peerId: string): void;
  /** A message this part handles; true when it took it. */
  receive?(from: string, m: TeamMsg): boolean;
  /** Its share of the state screens see. */
  view?(): Partial<TeamState>;
  onAction?(action: Action): void;
  stop?(): void;
}
