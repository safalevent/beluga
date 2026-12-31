import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { type Feature, TEAM_FEATURES, cannotTake } from '../../net/mesh/features.js';
import { Courier } from '../friend-share/courier.js';
import type { Action } from '../store.js';
import { fingerprint, pairKey, repoKey, repoLabel } from './fingerprint.js';
import type { TeamState } from './model.js';
import { type TeamMsg, forOlder, parseTeamFrame } from './protocol.js';
import { ownIds } from './own-ids.js';
import { type AcctLink, type AcctOffer, type RepoRec, type Taken, TeamAccount, rosterKey } from './account.js';
import { type ViewSource, teamView } from './team-view.js';
import { type Member, TeamRosters } from './roster.js';
import { carryKey, isCarryKey, isTrackerKey, onTrackerTeam } from './tracker-key.js';
import { TeamSiblings } from './siblings.js';
import { TeamComputers } from './computers.js';
import { COMPUTER_WORD } from '../../shared/assistant.js';
import { repoKey as originKey } from '../../shared/repo-key.js';

/**
 * Team boards (docs/tasks-and-plans.md, "Sharing with friends — phase 3"). Friends who each have
 * the same GitHub repository as a project on their own Mac can work on it as a team without
 * sharing the project: once both said yes, the two projects keep one board between them (tasks,
 * briefs, status, comments, who's on which issue), and plan drafts can be shared for review.
 * Chats and worktrees never travel (a conversation can be shared on purpose: friend-share).
 *
 * This part finds teammates and keeps who's in a team (BLG-221):
 * - On every link to a friend, each side sends fingerprints of its GitHub projects keyed for that
 *   pair (fingerprint.ts). A match is an offer on both Macs ("Ata also works on acme/api").
 * - Saying yes sends an invite; the team forms only when both said yes (an `accept`, or two
 *   invites crossing, which settle on the smaller link id). Either can leave; Not Now hides the
 *   offer until they ask.
 * - Teaming up is done in pairs, but a team is the group those pairs join (BLG-510): a friend of
 *   Ata's who teams up with Ata is on your team too. Every Mac keeps the group's roster
 *   (roster.ts, passed on over the links like the board), so anyone on the team sees everyone,
 *   any of them can invite a friend with the repository, and Leave Team leaves it for everyone.
 *   Changes reach everyone (board-sync.ts passes on what it hasn't seen).
 *
 * A board that syncs with a tracker (Linear, Jira, YouTrack) is found the same way (BLG-1942): its
 * tracker project has a key of its own (tracker-key.ts), fingerprinted beside the repositories. Such
 * a team keeps the board in step and nothing tied to a repository. Friends who have the repository
 * too team up on that instead, so two people are never a team twice on one project.
 *
 * Every computer of yours runs this, on its own network node, and talks to teammates itself
 * (BLG-1484). A team-up is your account's and is per repository (account.ts keeps it in step
 * between your computers); each computer works on its own project with that repository. A friend's
 * frame for a project goes to a computer of yours that has it (siblings.ts).
 *
 * Files: `teams.json` (links, offers, each computer's repositories), `team-roster.json` (who's on
 * each team), `team-outbox.json` (what waits for a teammate's Mac, this computer's own).
 */

export type { OfferRec, TeamDeps, TeamLink, TeamMesh, TeamPart, TeamRoute } from './service-types.js';
import type { OwnMessage, TeamDeps, TeamLink, TeamPart, TeamRoute } from './service-types.js';

/** How long a friend request to a teammate lasts (as one from a room). */
const BEFRIEND_TTL_MS = 24 * 60 * 60_000;

const REPOS_GAP_MS = 5_000;
/** What any computer of yours answers: finding teammates, links and the roster. The rest goes to one that has the project. */
const ACCOUNT_KINDS: ReadonlySet<string> = new Set(['repos', 'invite', 'accept', 'decline', 'leave', 'removed', 'roster', 'befriend']);
/** What can be taken before this computer knows its repositories (by link, or what their Mac has). */
const NO_REPOS_NEEDED: ReadonlySet<string> = new Set(['repos', 'leave', 'removed', 'roster', 'befriend']);
/** A friend's requests: handled by one computer of yours, once. */
const REQUESTS: ReadonlySet<string> = new Set(['knock', 'env_ask', 'review']);
/** Messages about a link id itself: sent with exactly that id. */
const EXACT_LINK: ReadonlySet<string> = new Set(['invite', 'accept', 'leave', 'removed']);
const idsOfLink = (l: TeamLink): string[] => [l.id, ...(l.also ?? [])];
const newLink = (): string => `tl_${randomBytes(9).toString('base64url')}`;

export class TeamBoards {
  readonly courier: Courier<TeamMsg>;
  /** Your account's team-ups, the same on every computer of yours (account.ts). */
  readonly account: TeamAccount;
  /** Project id → its repository (key and label), as its remote says. This computer's. */
  private repos = new Map<string, RepoRec>();
  /** Project id → the tracker project its board syncs with. This computer's. */
  private trackers = new Map<string, RepoRec>();
  /** This computer's repositories are known (frames for projects wait until then). */
  private reposReady = false;
  private readonly reposSent = new Map<string, number>();
  private readonly parts: TeamPart[] = [];
  private readonly offs: Array<() => void> = [];
  private reposTimer: NodeJS.Timeout | undefined;
  /** Friend requests already passed on (each goes through a Mac once). */
  private readonly befriended = new Set<string>();
  /** Teammates' former ids → the one they have now (BLG-1911): a teammate who didn't hear may still say the old one. */
  private readonly movedTo = new Map<string, string>();
  /** The links the parts work on now (this computer's projects), as last told, by each of their ids. */
  private here = new Map<string, TeamLink>();
  private partsTold = false;
  /** The boards your own computers keep in step, as the parts were last told. */
  private ownTold = '';
  /** Offers already notified (by what they were). */
  private readonly noticed = new Set<string>();
  /** An ack just taken matched a frame of this computer's. */
  private ackHit = false;
  private readonly siblings: TeamSiblings;
  private readonly computers: TeamComputers;
  private stopped = false;
  readonly now: () => number;
  /** Who's on each team (BLG-510), by repository. */
  readonly rosters: TeamRosters;

  constructor(readonly deps: TeamDeps) {
    this.now = deps.now ?? Date.now;
    const { mesh } = deps;
    this.account = new TeamAccount({ dir: deps.dir, now: this.now, changed: (keys) => mesh.account?.changed('team', keys.length ? keys : undefined), taken: (t) => this.taken(t), isMine: (p) => p !== this.self && this.isMine(p) });
    this.rosters = this.account.rosters;
    this.computers = new TeamComputers(mesh, this.account.devices);
    this.siblings = new TeamSiblings(mesh, { frame: (from, p) => this.onFrame(from, p, true), ack: (from, p) => this.onAck(from, p, true) });
    this.courier = new Courier<TeamMsg>(
      { isLinked: (p) => mesh.isLinked(p), send: (p, payload) => mesh.sendTeam(p, payload), parse: parseTeamFrame, mail: (p, payload) => mesh.mail?.(p, 'team', payload) ?? Promise.resolve(false), mailAfterMs: () => mesh.mailAfterMs },
      deps.dir ? path.join(deps.dir, 'team-outbox.json') : undefined,
      // Who has which change shows on the tasks (BLG-273).
      () => {
        this.ackHit = true;
        this.publish();
      },
    );
    this.courier.onMailed = () => this.publish();
  }

  get self(): string {
    return this.deps.mesh.peerId;
  }

  /** This computer's address among your computers (none: it's your only one). */
  get device(): string | undefined {
    return this.deps.mesh.deviceAddress;
  }

  private local: ReadonlySet<string> | undefined;
  private own: ReadonlySet<string> | undefined;
  /** The ids that are me on this computer's disk (BLG-1478): what it tells your other computers. */
  private get localIds(): ReadonlySet<string> {
    this.local ??= ownIds(this.deps.dir, this.self);
    return this.local;
  }

  /** Every id of mine: now, the ones I was before on this computer (BLG-1478), and on your other computers (BLG-1489). */
  get mine(): ReadonlySet<string> {
    if (this.own) return this.own;
    const others = [...this.account.devices].filter(([address]) => address !== this.device && this.computers.isOwn(address)).flatMap(([, d]) => d.ids ?? []);
    this.own = new Set([...this.localIds, ...others]);
    return this.own;
  }

  /** Your other computers said their ids: anything about one of them here goes (BLG-1489). → whether there were new ones. */
  private ownIdsChanged(): boolean {
    const before = this.own ?? this.localIds;
    this.own = undefined;
    const now = this.mine;
    if ([...now].every((id) => before.has(id))) return false;
    this.rosters.dropOwn(now, this.self);
    return true;
  }

  /** One of my own ids: never a teammate, and a link to it is ignored. */
  isMine(peerId: string): boolean {
    return this.mine.has(peerId);
  }

  /** Add a part (before start). */
  use(part: TeamPart): void {
    this.parts.push(part);
  }

  /** The part of a kind (TeamAssign, TeamPlans…), for the API. */
  part<T extends TeamPart>(kind: abstract new (...args: never[]) => T): T {
    const found = this.parts.find((p): p is T => p instanceof kind);
    if (!found) throw new Error('That part of team boards isn’t running');
    return found;
  }

  async start(): Promise<void> {
    this.rosters.dropOwn(this.mine, this.self);
    // Saved twice for one friend and repository by an older version: one from here on (BLG-1907).
    this.account.fold();
    const { mesh, store } = this.deps;
    const onTeam = (from: string, payload: unknown): void => this.onFrame(from, payload, false);
    const onLink = (peerId: string): void => this.linkUp(peerId);
    const onOwn = (m: OwnMessage): void => this.siblings.take(m);
    mesh.on('team', onTeam);
    const onCan = (peerId: string): void => {
      if (mesh.isFriend(peerId)) for (const p of this.parts) p.canMore?.(peerId);
    };
    mesh.on('link', onLink);
    mesh.on('can', onCan);
    mesh.on('own', onOwn);
    this.offs.push(() => {
      mesh.off('team', onTeam);
      mesh.off('link', onLink);
      mesh.off('can', onCan);
      mesh.off('own', onOwn);
    });
    this.offs.push(store.onAction((action) => this.onAction(action)));
    mesh.offer(TEAM_FEATURES, true);
    this.offs.push(() => mesh.offer(TEAM_FEATURES, false));
    if (mesh.onLeaving) this.offs.push(mesh.onLeaving(() => this.courier.mailAll()));
    if (mesh.account) this.offs.push(mesh.account.add(this.account.store()));
    this.courier.start();
    // Teams from before rosters: they start from your own links.
    for (const link of this.everyLink()) this.onRoster(link, link.since);
    this.publish();
    await this.refreshRepos();
    for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reposTimer);
    this.courier.stop();
    for (const off of this.offs.splice(0)) off();
    for (const p of this.parts) p.stop?.();
    this.deps.store.dispatch({ type: 'team_off' });
  }

  /**
   * A teammate's identity moved (BLG-1477, their old key signed it): their team links, offers and
   * roster lines go to the new id, so the team carries on with them as it was. So does what waits for
   * them, and what each part keeps under their id (BLG-1911).
   */
  movePeer(from: string, to: string): void {
    if (from === to || this.isMine(to)) return;
    this.movedTo.set(from, to);
    this.account.movePeer(from, to);
    this.courier.movePeer(from, to, (m) => this.forNewId(from, to, m));
    this.syncParts();
    for (const p of this.parts) p.movePeer?.(from, to);
    this.publish();
  }

  /** A message that names a repository by its fingerprint for the old id, for the new one. */
  private forNewId(from: string, to: string, m: TeamMsg): TeamMsg | undefined {
    if (m.k === 'repos') return undefined;
    if (!('print' in m)) return m;
    const repo = this.repoForPrint(from, m.print);
    return repo ? { ...m, print: fingerprint(pairKey(this.self, to), repo) } : undefined;
  }

  // ------------------------------------------------------------------ reading

  /** This computer's project carrying a repository's team: the one pinned, or the first with it. */
  projectFor(repo: string): string | undefined {
    const pinned = this.account.pins.get(repo);
    if (pinned && this.sourceOf(repo).get(pinned)?.key === repo) return pinned;
    // A tracker's team stays with the project you said yes on (tracker-key.ts): no other takes it over.
    if (isTrackerKey(repo) && this.account.live().some((l) => l.repo === repo)) return undefined;
    return [...this.sourceOf(repo)].filter(([, r]) => r.key === repo).map(([id]) => id).sort()[0];
  }

  private sourceOf(key: string): ReadonlyMap<string, RepoRec> {
    return isTrackerKey(key) ? this.trackers : this.repos;
  }

  /** What this project can be a team on: its repository first, then its tracker project. */
  private recsOf(projectId: string): RepoRec[] {
    return [this.repos.get(projectId), this.trackers.get(projectId)].filter((r): r is RepoRec => Boolean(r));
  }

  /** The teams this project carries here (of two projects with one tracker project, one carries its team). */
  private keysOf(projectId: string): string[] {
    return this.recsOf(projectId).map((r) => r.key).filter((k) => this.projectFor(k) === projectId);
  }

  /** What a project here is a repository of, for people (none: nothing others could have too). */
  repoLabelOf(projectId: string): string | undefined {
    return this.repos.get(projectId)?.label;
  }

  /** You asked a friend onto a project's team with its own key: their yes forms it. */
  expectYes(peerId: string, rec: RepoRec): void {
    if (this.linksIn(rec.key).some((l) => l.peerId === peerId)) throw new Error(`${this.nameOf(peerId)} is on this project’s team already`);
    this.account.putOffer({ peerId, repo: rec.key, label: rec.label, state: 'asked', link: newLink(), at: this.now(), dismissed: false });
    this.publish();
    this.deps.toast?.(`Asked ${this.nameOf(peerId)} to work on ${rec.label} with you`, 'success');
  }

  /** Not now, to such an invitation. */
  sayNo(peerId: string, key: string): void {
    this.send(peerId, { k: 'decline', print: fingerprint(pairKey(this.self, peerId), key) });
  }

  /** Your yes to such an invitation. */
  sayYes(peerId: string, rec: RepoRec): void {
    const link = newLink();
    this.account.putOffer({ peerId, repo: rec.key, label: rec.label, state: 'asked', link, at: this.now(), dismissed: false });
    this.send(peerId, { k: 'invite', print: fingerprint(pairKey(this.self, peerId), rec.key), link, project: this.projectNameOf(rec.key) });
  }

  /** The repository of a project here (its key). */
  repoOf(projectId: string): string | undefined {
    return this.repos.get(projectId)?.key;
  }

  /** A team-up as this computer's parts see it (none: its repository isn't here). */
  private toLocal(l: AcctLink): TeamLink | undefined {
    const projectId = l.repo ? this.projectFor(l.repo) : undefined;
    if (!projectId) return undefined;
    // The id they use themselves: an older Beluga may know only that one.
    const id = this.account.knownIds(l.id)[0]!;
    const also = this.account.idsOf(l.id).filter((x) => x !== id);
    return { id, ...(also.length ? { also } : {}), peerId: l.peerId, projectId, repo: l.repo!, theirProject: l.theirProject, since: l.since };
  }

  /** The links of this computer's projects, whether or not they're friends now. */
  private localLinks(): TeamLink[] {
    return this.account.live().flatMap((l) => (this.isMine(l.peerId) ? [] : (this.toLocal(l) ?? [])));
  }

  /** Every link (pair of teammates on a project) of this computer's projects: what the parts work on. */
  allLinks(): readonly TeamLink[] {
    return this.localLinks().filter((l) => this.deps.mesh.isFriend(l.peerId));
  }

  linkById(id: string): TeamLink | undefined {
    const l = this.account.byId(id);
    const link = l && this.toLocal(l);
    return link && this.deps.mesh.isFriend(link.peerId) && !this.isMine(link.peerId) ? link : undefined;
  }

  /** Every team-up of your account's, whichever computers of yours have its repository. */
  private everyLink(): readonly AcctLink[] {
    return this.account.live().filter((l) => this.deps.mesh.isFriend(l.peerId) && !this.isMine(l.peerId));
  }

  /** The links of one team (a repository, or where a team-up from before was). */
  private linksIn(key: string): readonly AcctLink[] {
    return this.everyLink().filter((l) => rosterKey(l) === key);
  }

  /** The links of one project. */
  linksOf(projectId: string): readonly TeamLink[] {
    return this.allLinks().filter((l) => l.projectId === projectId);
  }

  /** The links of a project whose teammates have its repository too: for what belongs to the code (env files, plans, worktrees). */
  repoLinksOf(projectId: string): readonly TeamLink[] {
    return this.linksOf(projectId).filter((l) => !isTrackerKey(l.repo));
  }

  /** Every link made on a repository. */
  repoLinks(): readonly TeamLink[] {
    return this.allLinks().filter((l) => !isTrackerKey(l.repo));
  }

  /** Someone on a project's team through its tracker only: they sync it themselves, and may not have its code. */
  tasksOnlyMate(projectId: string, peerId: string): boolean {
    return !this.rosters.of(this.repoOf(projectId) ?? '')[peerId]?.on && this.keysOf(projectId).some((k) => isTrackerKey(k) && this.rosters.of(k)[peerId]?.on);
  }

  /** Whether a project is worked on as a team. */
  teamed(projectId: string): boolean {
    return this.linksOf(projectId).length > 0;
  }

  nameOf(peerId: string): string {
    if (peerId === this.self) return this.selfName();
    // One on the team through others isn't a friend: the name the team knows them by.
    if (!this.deps.mesh.isFriend(peerId)) {
      for (const key of this.rosters.keys()) {
        const m = this.rosters.of(key)[peerId];
        if (m) return m.name;
      }
    }
    return this.deps.mesh.nameFor(peerId);
  }

  private selfName(): string {
    return this.deps.store.getState().network.self?.name ?? this.deps.mesh.nameFor(this.self);
  }

  /** Who's on a project's team (not me). */
  membersOf(projectId: string): Member[] {
    // Someone on both its teams (the repository's, the tracker's) is one person.
    const all = this.keysOf(projectId).flatMap((k) => this.rosters.members(k, this.mine));
    return all.filter((m, i) => all.findIndex((x) => x.peerId === m.peerId) === i);
  }

  /** The names of who's on a project's team (not me). */
  teamNames(projectId: string): string[] {
    return this.namesOf(this.membersOf(projectId));
  }

  private namesIn(key: string): string[] {
    return this.namesOf(this.rosters.members(key, this.mine));
  }

  private namesOf(members: readonly Member[]): string[] {
    return members.map((m) => (this.deps.mesh.isFriend(m.peerId) ? this.deps.mesh.nameFor(m.peerId) : m.name));
  }

  /** Why a teammate's Beluga can't take this (said the cannotTake way), or undefined. */
  cannot(peerId: string, feature: Feature): string | undefined {
    const { mesh } = this.deps;
    return cannotTake(mesh.nameFor(peerId), mesh.belugaOf(peerId), feature, mesh.isLinked(peerId));
  }

  /**
   * A message for a teammate that must arrive (it waits for their Mac). On a link merged from a few
   * (BLG-1907) it goes under the id they use; until they used one, under each: their Beluga drops
   * the ids it doesn't know, and takes the same message twice as once.
   */
  send(to: string, m: TeamMsg, key?: string): void {
    const link = 'link' in m && !EXACT_LINK.has(m.k) ? this.account.byId(m.link) : undefined;
    if (!link || !('link' in m) || this.account.isHeard(m.link)) return this.sendExact(to, m, key);
    const known = this.account.knownIds(link.id);
    const ids = this.account.isHeard(known[0]!) ? known.slice(0, 1) : known;
    ids.forEach((id, i) => this.sendExact(to, { ...m, link: id }, key && (i ? `${key}@${id}` : key)));
  }

  /** Send with exactly the link id it names (its content is made for that id: env fingerprints). */
  sendExact(to: string, m: TeamMsg, key?: string): void {
    if (this.barred(m)) return;
    const old = !this.deps.mesh.belugaOf(to)?.can.includes('team.tracker');
    this.courier.send(to, old ? forOlder(m) : m, { reliable: true, ...(key ? { key } : {}) });
  }

  /** A message of the moment: over a live link, or not at all. */
  sendLive(to: string, m: TeamMsg): void {
    if (!this.barred(m)) this.courier.send(to, m, { reliable: false });
  }

  /** Something of a repository, on a team made through a tracker: it neither goes nor is taken. */
  private barred(m: TeamMsg): boolean {
    return 'link' in m && !onTrackerTeam(m.k) && isTrackerKey(this.account.byId(m.link)?.repo);
  }

  /** The ids of a link its teammate surely knows (all of them until they used one). */
  knownIds(link: TeamLink): readonly string[] {
    return this.account.knownIds(this.account.byId(link.id)?.id ?? link.id);
  }

  /** A teammate used this link id: what goes to them uses it too, and what they may have dropped is compared again. */
  private hear(from: string, id: string): void {
    const link = this.account.byId(id);
    if (!link || link.peerId !== from || this.account.isHeard(id)) return;
    const before = this.account.knownIds(link.id)[0];
    this.account.hear(id);
    if (this.account.knownIds(link.id)[0] === before) return;
    this.syncParts();
    this.sendRoster(link);
    for (const p of this.parts) p.linkUp?.(from);
  }

  // ------------------------------------------------------------------ your computers (BLG-1484)

  /**
   * Whether this computer speaks for your account on a repository (it has it, and of your computers
   * with it comes first by address). `linked`: among those linked now (who says an offer is new),
   * or all (who settles a task number clash, the same answer on every computer of yours).
   */
  decides(repo: string, linked: boolean): boolean {
    if (!this.projectFor(repo)) return false;
    // A tracker team's one computer (projectFor finds none on the others).
    if (isTrackerKey(repo) && this.account.live().some((l) => l.repo === repo)) return true;
    return this.computers.first(repo, linked);
  }

  /** Whether this computer settles a task number clash on this project's team (board-sync.ts). */
  settlesNumbers(projectId: string): boolean {
    const key = this.keysOf(projectId)[0];
    return key ? this.decides(key, false) : false;
  }

  /** Your other computers working on a task now (board-sync.ts knows), by address. */
  workingOn(issueId: string): string[] {
    return [...new Set(this.parts.flatMap((p) => p.workingOn?.(issueId) ?? []))];
  }

  /** A computer of your account's now (a forgotten one isn't). */
  isOwnDevice(address: string): boolean {
    return this.computers.isOwn(address);
  }

  /** A linked computer of yours, by address. */
  linkedSibling(address: string): boolean {
    return this.computers.linked(address);
  }

  /** A linked computer of yours still has this project's repository (one on a host only its origin names: taken as yes). */
  siblingHas(address: string, projectId: string): boolean {
    const repo = this.repoOf(projectId);
    return this.linkedSibling(address) && (!repo || this.computers.holders(repo, true).includes(address));
  }

  /** Every repository of your account's: this computer's, and what your other computers said. */
  private allRepos(): Map<string, string> {
    const all = this.computers.repos([...this.repos.values(), ...this.trackers.values()]);
    return new Map([...all].filter(([key]) => !isCarryKey(key)));
  }

  /** Your computers that take a team's messages: with its repository, or the one that carries its tracker project. */
  private holdersOf(key: string, linked: boolean): string[] {
    return this.computers.holders(isTrackerKey(key) ? carryKey(key) : key, linked);
  }

  /** Tell your other computers what this one has, and which tracker teams it carries. → whether that changed. */
  private tellDevice(): boolean {
    if (!this.device || !this.reposReady) return false;
    const carried = [...new Set(this.account.live().flatMap((l) => (isTrackerKey(l.repo) && this.projectFor(l.repo!) ? [l.repo!] : [])))];
    const recs = [...this.repos.values(), ...this.trackers.values(), ...carried.map((key) => ({ key: carryKey(key), label: '' }))];
    return this.account.setDevice(this.device, [...new Map(recs.map((r) => [r.key, r])).values()], [...this.localIds].filter((id) => id !== this.self));
  }

  /** A yes said on a tracker project that came to nothing, or a team left: its project isn't kept for it any more. */
  private prunePins(): void {
    for (const key of [...this.account.pins.keys()]) {
      if (!isTrackerKey(key) || this.account.live().some((l) => l.repo === key)) continue;
      if (![...this.account.offers.values()].some((o) => o.repo === key && !o.moved && o.state === 'asked')) this.account.pins.delete(key);
    }
  }

  private labelOf(repo: string): string {
    return this.allRepos().get(repo) ?? this.account.live().find((l) => l.repo === repo && l.label)?.label ?? repo;
  }

  /** This computer's id among your devices, as team files from before named computers. */
  private isHere(machine: string): boolean {
    return machine === '' || machine === this.deps.here?.();
  }

  /** Team-ups from before BLG-1484: this computer's own get their repository (account.ts `claim`). */
  private claim(): void {
    // Roster lines that moved go to your other computers with the next comparison.
    if (this.account.claim(this.repos, (machine) => this.isHere(machine))) this.deps.mesh.account?.changed('team');
  }

  /** Tell the parts which links are this computer's now: new ones joined (fresh after start), gone ones left. */
  private syncParts(): void {
    if (!this.reposReady || this.stopped) return;
    this.prunePins();
    this.tellDevice();
    const links = this.localLinks();
    // By every id: a link merged into another, or known by another of its ids, is still there.
    const now = new Map(links.flatMap((l) => idsOfLink(l).map((id) => [id, l] as const)));
    const before = this.here;
    this.here = now;
    for (const l of links) for (const id of l.also ?? []) if (before.get(id)?.id !== l.id) for (const p of this.parts) p.relinked?.(id, l);
    for (const l of new Set(before.values())) if (!idsOfLink(l).some((id) => now.get(id)?.projectId === l.projectId)) for (const p of this.parts) p.left?.(l);
    const fresh = this.partsTold;
    this.partsTold = true;
    for (const l of links) if (!idsOfLink(l).some((id) => before.get(id)?.projectId === l.projectId)) for (const p of this.parts) p.joined?.(l, fresh);
  }

  /**
   * Tell the parts which projects' boards your own computers keep in step (BLG-1901): each with a git
   * origin on any host (or a Plastic repository), once your account has another computer. Two
   * projects here with one repository: the one that carries its team, or the first.
   */
  private syncOwnBoards(): void {
    if (!this.reposReady || this.stopped) return;
    const boards = new Map<string, string>();
    if (this.deps.mesh.account && this.computers.others().length) {
      const taken = new Set<string>();
      for (const p of [...this.deps.store.getState().projects].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        if (!p.root) continue;
        const known = this.repoOf(p.id);
        const repo = known ?? (p.origin && !p.origin.startsWith('plastic:') ? originKey(p.origin) : undefined);
        if (!repo || taken.has(repo) || (this.projectFor(repo) ?? p.id) !== p.id) continue;
        taken.add(repo);
        boards.set(p.id, repo);
      }
    }
    const told = JSON.stringify([...boards]);
    if (told === this.ownTold) return;
    this.ownTold = told;
    for (const p of this.parts) p.ownBoards?.(boards);
  }

  /** Items from another computer of yours were merged (account.ts). */
  private taken(t: Taken): void {
    if (this.stopped) return;
    this.syncOwnBoards();
    if (t.links) {
      this.claim();
      this.pruneRosters();
      this.syncParts();
    }
    // Another computer's old ids are mine too: its links and roster lines about them go here (BLG-1489).
    if (t.devices && this.ownIdsChanged()) this.syncParts();
    if (t.devices) for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
    if (t.theirs || t.devices || t.roster.length) this.findOffers();
    for (const o of t.offers) this.notice(o);
    this.publish();
  }

  /** Rosters of teams no longer on are forgotten. */
  private pruneRosters(): void {
    const on = new Set(this.account.live().map(rosterKey));
    for (const key of this.rosters.keys()) if (!on.has(key)) this.rosters.forget(key);
  }

  /** An offer is new (or newly theirs to answer): said once, by the computer of yours that speaks for its repository. */
  private notice(o: AcctOffer): void {
    if (!o.repo || o.dismissed || o.auto || o.moved || !this.deps.mesh.isFriend(o.peerId) || !this.decides(o.repo, true)) return;
    const projectId = this.projectFor(o.repo)!;
    const id = `${o.peerId}:${o.repo}:${o.state}:${o.link ?? ''}`;
    if (this.noticed.has(id)) return;
    this.noticed.add(id);
    const label = this.labelOf(o.repo);
    const name = this.nameOf(o.peerId);
    if (o.state === 'found') {
      this.deps.notify?.({ kind: 'people', tag: 'invited', title: `${name} also works on ${label}`, body: 'Team up to keep your tasks for it in step. Nothing is shared until you both say yes.', need: `team:${o.peerId}:${projectId}`, key: `team-offer:${o.peerId}:${projectId}` });
    } else if (o.state === 'invited' && o.link) {
      const others = (o.team ?? []).filter((n) => n !== name);
      this.deps.notify?.({ kind: 'needsYou', tag: 'invited', title: others.length ? `${name} invited you to the ${label} team` : `${name} wants to team up on ${label}`, body: `Your tasks for it would stay in step. Chats stay on your own ${COMPUTER_WORD}.`, need: `team:${o.peerId}:${projectId}`, key: `team-invite:${o.link}` });
    }
  }

  // ------------------------------------------------------------------ teaming up

  /**
   * Team Up (yes) or Not Now (no) on an offer. Yes works without one too, for a friend whose Mac
   * has the repository (Team Up With ▸, Invite to Team ▸): Not Now never stops you asking later.
   */
  answer(peerId: string, projectId: string, yes: boolean): void {
    const found = this.offersOn(peerId, projectId, yes);
    if (!found.length) throw new Error('That offer isn’t here any more');
    if (!yes) {
      for (const { repo, rec } of found) {
        // Not now to their invite, or taking yours back: they hear it either way.
        if (rec.state === 'invited' || rec.state === 'asked') this.send(peerId, { k: 'decline', print: fingerprint(pairKey(this.self, peerId), repo.key) });
        this.account.putOffer({ ...rec, state: 'found', dismissed: true, link: undefined });
      }
      this.publish();
      return;
    }
    const { repo, rec } = found[0]!;
    const print = fingerprint(pairKey(this.self, peerId), repo.key);
    const { mesh } = this.deps;
    if (!mesh.isFriend(peerId)) throw new Error('Add them as a friend first');
    const why = this.cannot(peerId, 'team.board');
    if (why) throw new Error(why);
    // The project you say yes on is the one that shares its board.
    if (isTrackerKey(repo.key)) this.account.pins.set(repo.key, projectId);
    const project = this.projectName(projectId);
    if (rec.state === 'invited' && rec.link) {
      this.send(peerId, { k: 'accept', print, link: rec.link, project });
      this.join(peerId, repo.key, rec.link, rec.theirProject ?? '');
      return;
    }
    const link = rec.state === 'asked' && rec.link ? rec.link : newLink();
    this.account.putOffer({ ...rec, label: repo.label, state: 'asked', link, at: this.now(), dismissed: false });
    this.publish();
    const team = this.namesIn(repo.key);
    this.send(peerId, { k: 'invite', print, link, project, ...(team.length ? { team: [this.selfName(), ...team].slice(0, 50) } : {}) });
    this.deps.toast?.(`Asked ${mesh.nameFor(peerId)} to team up on ${repo.label}`, 'success');
  }

  /**
   * What this friend and I could team up on for a project: its repository or its tracker project, the
   * one that waits for an answer first, then the repository (`any`: also with no offer, when their
   * computer has it).
   */
  private offersOn(peerId: string, projectId: string, any: boolean): Array<{ readonly repo: RepoRec; readonly rec: Omit<AcctOffer, 'rev'> }> {
    const key = pairKey(this.self, peerId);
    const theirs = this.theirsOf(peerId);
    const rank = (o: Omit<AcctOffer, 'rev'>): number => (o.state === 'invited' ? 0 : o.state === 'asked' ? 1 : 2);
    return this.recsOf(projectId)
      .filter((repo) => !isTrackerKey(repo.key) || (this.projectFor(repo.key) === projectId && !this.teamedOn(peerId, projectId)))
      .flatMap((repo) => {
        const rec: Omit<AcctOffer, 'rev'> | undefined = this.account.offer(peerId, repo.key) ?? (any && theirs?.has(fingerprint(key, repo.key)) ? { peerId, repo: repo.key, label: repo.label, state: 'found', at: this.now() } : undefined);
        // Not Now said to the repository, and they don't have it any more: nothing to say yes to.
        if (any && rec?.dismissed && !theirs?.has(fingerprint(key, repo.key))) return [];
        return rec ? [{ repo, rec }] : [];
      })
      .sort((a, b) => rank(a.rec) - rank(b.rec));
  }

  /** Whether this friend and I are a team on a project already, on its repository or its tracker project. */
  private teamedOn(peerId: string, projectId: string): boolean {
    return this.linksOf(projectId).some((l) => l.peerId === peerId);
  }

  /** Leave a project's team (one teammate, or all of them). Your tasks stay on your board. */
  leave(projectId: string, peerId?: string): void {
    const keys = this.keysOf(projectId);
    const gone = keys.flatMap((k) => this.leaveLinks(k, peerId));
    if (!gone.length) return;
    const label = this.labelOf(gone[0]!.repo ?? keys[0]!);
    this.deps.toast?.(gone.length === 1 ? `You left the team with ${this.nameOf(gone[0]!.peerId)} on ${label}` : `You left the team on ${label}`, 'success');
  }

  /**
   * Take one teammate off a project's team, for everyone (BLG-1292). Anyone on the team can: the
   * roster says they're off, each teammate linked with them drops that link and tells them, and
   * they leave the team on their own Mac. Their tasks stay on their board; nothing else is undone.
   */
  remove(projectId: string, peerId: string): void {
    if (peerId === this.self) throw new Error('To take yourself off, use Leave Team');
    const teams = this.keysOf(projectId).filter((k) => this.linksIn(k).length);
    const repo = teams.find((k) => this.rosters.of(k)[peerId]?.on || this.linksIn(k).some((l) => l.peerId === peerId)) ?? teams[0];
    if (!repo) throw new Error('This project has no team');
    const was = this.rosters.of(repo)[peerId];
    const linked = this.linksIn(repo).find((l) => l.peerId === peerId);
    if (!was?.on && !linked) throw new Error('They aren’t on this project’s team');
    const name = this.nameOf(peerId);
    this.account.putMember(repo, { peerId, name: was?.name || name, since: was?.since ?? linked?.since ?? this.now(), on: false, at: Math.max(this.now(), (was?.at ?? 0) + 1), by: this.selfName().slice(0, 80) });
    this.shareRoster(repo, peerId);
    if (linked) this.cutOff(linked, this.selfName());
    this.deps.toast?.(`${name} is off the ${this.labelOf(repo)} team`, 'success');
  }

  /** Tell someone taken off the team so, and drop the link with them. */
  private cutOff(link: AcctLink, by: string): void {
    for (const id of this.account.idsOf(link.id)) this.send(link.peerId, { k: 'removed', link: id, by: by.slice(0, 80) });
    this.drop(link);
  }

  /** Drop a team's links (one teammate's, or all) and tell them. → the links that went. */
  private leaveLinks(key: string, peerId?: string): readonly AcctLink[] {
    const gone = this.linksIn(key).filter((l) => !peerId || l.peerId === peerId);
    if (!gone.length) return gone;
    // All of them (or the last ones you had): you're off the team for everyone, not only off these links (BLG-510).
    const all = gone.length === this.linksIn(key).length;
    for (const link of gone) {
      for (const id of this.account.idsOf(link.id)) this.send(link.peerId, { k: 'leave', link: id, ...(all ? { all: true as const } : {}) });
      this.drop(link);
    }
    // A teammate's link still on its way (asked, not yet accepted) goes too: its late accept gets a
    // leave back instead of putting you on the team you just left.
    if (all) this.withdrawAsked(key);
    return gone;
  }

  /**
   * Ask someone on a project's team who isn't your friend to be friends (BLG-510): a one-time
   * invitation only they can use, passed on by teammates until it reaches them. Nothing changes
   * unless they accept.
   */
  async befriend(projectId: string, peerId: string): Promise<{ name: string }> {
    const { mesh, store } = this.deps;
    const repo = this.keysOf(projectId).find((k) => this.rosters.of(k)[peerId]?.on) ?? '';
    const member = this.rosters.members(repo, this.mine).find((m) => m.peerId === peerId);
    if (!member) throw new Error('They aren’t on this project’s team');
    if (mesh.isFriend(peerId)) throw new Error(`${member.name} is already your friend`);
    if (!mesh.createInvite || !this.linksIn(repo).length) throw new Error('Turn on talking with friends first');
    const invite = await mesh.createInvite({ ttlMs: BEFRIEND_TTL_MS, for: peerId });
    const id = randomBytes(9).toString('base64url');
    this.befriended.add(id);
    for (const link of this.linksIn(repo)) this.send(link.peerId, { k: 'befriend', link: link.id, id, from: this.self, to: peerId, name: this.selfName().slice(0, 80), invite: invite.link, expiresAt: invite.expiresAt });
    store.dispatch({ type: 'net_offer', offer: { peerId, name: member.name.slice(0, 64), dir: 'out', at: this.now(), expiresAt: invite.expiresAt, via: this.labelOf(repo) } });
    return { name: member.name };
  }

  /** A friend request on its way through the team: theirs to keep, or passed on to the rest (once). */
  private onBefriend(link: AcctLink, m: Extract<TeamMsg, { k: 'befriend' }>): void {
    if (this.befriended.has(m.id) || m.expiresAt <= this.now()) return;
    this.befriended.add(m.id);
    if (this.befriended.size > 500) this.befriended.delete(this.befriended.values().next().value!);
    const key = rosterKey(link);
    const roster = this.rosters.of(key);
    if (m.to === this.self) {
      if (!roster[m.from]?.on) return;
      this.deps.onFriendAsk?.({ from: m.from, name: m.name, link: m.invite, expiresAt: m.expiresAt, via: link.repo ? this.labelOf(link.repo) : link.theirProject });
      return;
    }
    // Only between people on this team.
    if (!roster[m.from]?.on || !roster[m.to]?.on) return;
    for (const l of this.linksIn(key)) if (l.peerId !== link.peerId) this.send(l.peerId, { ...m, link: l.id });
  }

  /** `quiet`: two friends already on the team, linked by themselves (nothing new to tell). */
  private join(peerId: string, repo: string, id: string, theirProject: string, quiet = false): void {
    const had = this.account.live().find((l) => l.peerId === peerId && l.repo === repo);
    if (had) return this.alsoKnown(had, id);
    const projectId = this.projectFor(repo);
    // A team on the repository already: the tracker's would be the same two people twice.
    if (isTrackerKey(repo) && projectId && this.teamedOn(peerId, projectId)) {
      this.send(peerId, { k: 'leave', link: id });
      return;
    }
    const label = this.labelOf(repo);
    const others = this.namesIn(repo).filter((n) => n !== this.nameOf(peerId));
    const link = this.account.putLink({ id, peerId, repo, label, theirProject: theirProject.slice(0, 200), since: this.now() });
    // The offer is done: it stays answered (not offered again by itself).
    const rec = this.account.offer(peerId, repo);
    if (rec) this.account.putOffer({ ...rec, state: 'found', dismissed: true, link: undefined, auto: undefined });
    this.onRoster(link, link.since);
    if (!quiet) this.deps.notify?.({ kind: 'people', tag: 'joined', title: others.length ? `${this.nameOf(peerId)} is on the ${label} team with you` : `You and ${this.nameOf(peerId)} are a team on ${label}`, body: `Your tasks for it stay in step from now on. Chats stay on your own ${COMPUTER_WORD}.`, key: `team:${id}` });
    this.syncParts();
    if (!isTrackerKey(repo) && projectId) this.replaceTracker(peerId, projectId);
    this.publish();
  }

  /** You two are a team on the repository now: the one through the tracker did less, and goes. */
  private replaceTracker(peerId: string, projectId: string): void {
    for (const l of this.everyLink()) {
      if (l.peerId !== peerId || !isTrackerKey(l.repo) || this.projectFor(l.repo!) !== projectId) continue;
      for (const id of this.account.idsOf(l.id)) this.send(peerId, { k: 'leave', link: id });
      this.drop(l);
    }
  }

  /** They keep a team-up you have under another id (each side said yes twice at once): it works under both. */
  private alsoKnown(link: AcctLink, id: string): void {
    if (this.account.byId(id) || this.account.gone.has(id)) return;
    this.account.putLink({ ...link, id });
    this.syncParts();
    this.publish();
  }

  // ------------------------------------------------------------------ the roster (BLG-510)

  /** A link is there: me and them on the roster (if not already), and the group's roster to everyone. */
  private onRoster(link: AcctLink, at: number): void {
    const key = rosterKey(link);
    const { peerId } = link;
    const roster = this.rosters.of(key);
    const mine = roster[this.self];
    let changed = false;
    if (!mine?.on) changed = this.account.putMember(key, { peerId: this.self, name: this.selfName(), since: at, on: true, at: Math.max(at, (mine?.at ?? 0) + 1) }) || changed;
    else if (mine.name !== this.selfName()) changed = this.account.putMember(key, { ...mine, name: this.selfName(), at: Math.max(this.now(), mine.at + 1) }) || changed;
    const theirs = roster[peerId];
    if (!theirs?.on) changed = this.account.putMember(key, { peerId, name: this.deps.mesh.nameFor(peerId), since: at, on: true, at: Math.max(at, (theirs?.at ?? 0) + 1) }) || changed;
    if (changed) this.shareRoster(key);
    else this.sendRoster(link);
  }

  private sendRoster(link: AcctLink): void {
    const members = Object.values(this.rosters.of(rosterKey(link))).slice(0, 200);
    if (members.length) this.send(link.peerId, { k: 'roster', link: link.id, members }, `roster:${link.id}`);
  }

  /** The roster changed here: to every teammate linked to me (but who it came from). */
  private shareRoster(key: string, except?: string): void {
    for (const link of this.linksIn(key)) if (link.peerId !== except) this.sendRoster(link);
    this.publish();
  }

  private takeRoster(link: AcctLink, members: readonly Member[]): void {
    const key = rosterKey(link);
    const mineSince = this.rosters.of(key)[this.self]?.since ?? 0;
    const won = this.account.mergeMembers(key, members.map((m) => ({ ...m, peerId: this.movedTo.get(m.peerId) ?? m.peerId })), this.mine);
    if (!won.length) return;
    // A friend of mine turned out to be on the team: link up with them (findOffers).
    if (won.some((m) => m.on && this.deps.mesh.isFriend(m.peerId))) queueMicrotask(() => this.findOffers());
    const label = link.repo ? this.labelOf(link.repo) : link.theirProject;
    for (const m of won) {
      // Who joined after you, through someone else (not the friend you teamed up with: you heard).
      if (!m.on || m.since <= mineSince || this.linksIn(key).some((l) => l.peerId === m.peerId)) continue;
      this.deps.notify?.({ kind: 'people', tag: 'joined', title: `${m.name} joined the ${label} team`, body: `${this.nameOf(link.peerId)} passed it on: their tasks for it stay in step with yours.`, key: `team-member:${key}:${m.peerId}:${m.since}` });
    }
    this.shareRoster(key, link.peerId);
    // Someone taken off the team (BLG-1292): my link with them goes too, and they hear it.
    for (const m of won) {
      const theirs = m.on ? undefined : this.linksIn(key).find((l) => l.peerId === m.peerId);
      if (theirs) this.cutOff(theirs, m.by || this.nameOf(link.peerId));
    }
  }

  /** Invites of mine to a team that wait for an answer: not offered again by themselves. */
  private withdrawAsked(repo: string): void {
    const asked = [...this.account.offers.values()].filter((o) => o.repo === repo && !o.moved && o.state === 'asked');
    for (const o of asked) this.account.putOffer({ peerId: o.peerId, repo, label: o.label, state: 'found', at: this.now(), dismissed: true });
    if (asked.length) this.publish();
  }

  private drop(link: AcctLink): void {
    this.account.dropLink(link.id);
    // Not offered again by itself: it waits until either of you asks.
    if (link.repo) this.account.putOffer({ peerId: link.peerId, repo: link.repo, label: link.label, state: 'found', at: this.now(), dismissed: true });
    // Off the team altogether: who was on it isn't yours to keep.
    if (!this.linksIn(rosterKey(link)).length) this.rosters.forget(rosterKey(link));
    this.syncParts();
    this.publish();
  }

  // ------------------------------------------------------------------ the link

  private linkedFriends(): string[] {
    const { mesh, store } = this.deps;
    return store
      .getState()
      .network.friends.map((f) => f.peerId)
      .filter((p) => mesh.isFriend(p) && mesh.isLinked(p));
  }

  private linkUp(peerId: string): void {
    if (!this.deps.mesh.isFriend(peerId)) return;
    this.sendRepos(peerId, true);
    // Who's on the team may have changed while we were apart.
    for (const link of this.everyLink()) if (link.peerId === peerId) this.sendRoster(link);
    this.courier.flush(peerId, true);
    for (const p of this.parts) p.linkUp?.(peerId);
  }

  /** Your account's repositories' fingerprints for this friend (every computer's: you're one to them). */
  private sendRepos(peerId: string, force = false): void {
    const last = this.reposSent.get(peerId) ?? 0;
    if (!force && this.now() - last < REPOS_GAP_MS) return;
    const key = pairKey(this.self, peerId);
    const prints = [...new Set([...this.allRepos().keys()].map((r) => fingerprint(key, r)))].slice(0, 500);
    if (this.deps.mesh.isLinked(peerId) && this.courier.send(peerId, { k: 'repos', prints }, { reliable: false })) this.reposSent.set(peerId, this.now());
  }

  private theirsOf(peerId: string): ReadonlySet<string> | undefined {
    const t = this.account.theirs.get(peerId);
    return t ? new Set(t.prints) : undefined;
  }

  /** The repository of yours (on any computer of yours) with this fingerprint for this friend. */
  private repoForPrint(peerId: string, print: string): string | undefined {
    const key = pairKey(this.self, peerId);
    return [...this.allRepos().keys()].find((r) => fingerprint(key, r) === print);
  }

  /** An acknowledgement: it clears this computer's outbox, or your other computer's that sent the frame. */
  private onAck(from: string, payload: unknown, passed: boolean): void {
    this.ackHit = false;
    this.courier.receive(from, payload);
    if (!this.ackHit && !passed) this.siblings.passAck(from, payload);
  }

  /** A friend's frame (`passed`: another computer of yours passed it here: handled here, whatever it is). */
  private onFrame(from: string, payload: unknown, passed: boolean): void {
    if (this.stopped || !this.deps.mesh.isFriend(from) || this.isMine(from)) return;
    const frame = parseTeamFrame(payload);
    if (!frame) return;
    if ('ack' in frame) return this.onAck(from, payload, passed);
    const { m } = frame;
    // Not yet knowing this computer's repositories, a frame that needs them can't be placed: it comes again (unacknowledged).
    if (!this.reposReady && !NO_REPOS_NEEDED.has(m.k)) return;
    if (!passed && !ACCOUNT_KINDS.has(m.k)) {
      const route = this.routeOf(from, m);
      // A computer of yours that can take it is away: it waits in their outbox.
      if (route === 'hold') return;
      if (route !== 'here' && this.siblings.forward(route, from, payload)) return;
    }
    const request = REQUESTS.has(m.k);
    // A request another computer of yours handled already (the friend sent it again): acknowledged, not handled again.
    if (request && this.siblings.handled(from, frame.f)) {
      this.courier.receive(from, payload);
      return;
    }
    const got = this.courier.receive(from, payload);
    if (!got) return;
    if (request) this.siblings.handle(from, got.id);
    this.dispatch(from, got.m);
  }

  /** Which computer of yours takes a friend's frame for a project. */
  private routeOf(from: string, m: TeamMsg): TeamRoute | 'hold' {
    const id = 'link' in m ? m.link : undefined;
    const acct = id ? this.account.byId(id) : undefined;
    // Not a team-up of yours (any more): taken here, and let go as before.
    if (!acct || acct.peerId !== from) return 'here';
    const link = this.toLocal(acct);
    if (!link) {
      const to = acct.repo ? this.holdersOf(acct.repo, true)[0] : undefined;
      if (to) return { to };
      return this.heldElsewhere(acct) ? 'hold' : 'here';
    }
    for (const p of this.parts) {
      const r = p.route?.(from, m, link);
      if (r) return r;
    }
    return 'here';
  }

  /** A computer of yours that isn't linked now has this team-up's project (or, from before, may have it). */
  private heldElsewhere(l: AcctLink): boolean {
    if (!this.computers.others().length) return false;
    if (l.repo) return this.holdersOf(l.repo, false).length > 0;
    return Boolean(l.was && !this.isHere(l.was.machine));
  }

  private dispatch(from: string, m: TeamMsg): void {
    if (this.barred(m)) return;
    if ('link' in m && !EXACT_LINK.has(m.k)) this.hear(from, m.link);
    switch (m.k) {
      case 'repos':
        return this.onRepos(from, m.prints);
      case 'invite':
        return this.onInvite(from, m.print, m.link, m.project, m.team);
      case 'accept':
        return this.onAccept(from, m.print, m.link, m.project);
      case 'decline':
        return this.onDecline(from, m.print);
      case 'leave': {
        const link = this.account.byId(m.link);
        if (!link || link.peerId !== from) return;
        const name = this.nameOf(from);
        const key = rosterKey(link);
        this.drop(link);
        // They left the whole team: off the roster for everyone still on it.
        if (m.all && this.linksIn(key).length) {
          const was = this.rosters.of(key)[from];
          if (this.account.putMember(key, { peerId: from, name, since: was?.since ?? link.since, on: false, at: Math.max(this.now(), (was?.at ?? 0) + 1) })) this.shareRoster(key);
        }
        this.deps.toast?.(`${name} left the team on ${link.repo ? this.labelOf(link.repo) : link.theirProject}`, 'info');
        return;
      }
      case 'removed': {
        const link = this.account.byId(m.link);
        if (!link || link.peerId !== from) return;
        const label = link.repo ? this.labelOf(link.repo) : link.theirProject;
        // Off the whole team: the rest hear it from us too (a teammate on an older Beluga only knows "leave").
        this.leaveLinks(rosterKey(link));
        this.deps.notify?.({ kind: 'people', tag: 'left', title: `${m.by || this.nameOf(from)} took you off the ${label} team`, body: 'Your tasks for it stay on your board. They no longer stay in step with the team.', key: `team-removed:${link.id}` });
        return;
      }
      case 'roster': {
        const link = this.account.byId(m.link);
        if (!link || link.peerId !== from) return;
        return this.takeRoster(link, m.members);
      }
      case 'befriend': {
        const link = this.account.byId(m.link);
        if (!link || link.peerId !== from) return;
        return this.onBefriend(link, m);
      }
      default:
        for (const p of this.parts) if (p.receive?.(from, m)) return;
    }
  }

  private onRepos(from: string, prints: readonly string[]): void {
    this.account.setTheirs(from, prints);
    // They may not have mine yet (their link came up first): say it back, not too often.
    this.sendRepos(from);
    this.findOffers();
  }

  /**
   * Whether a friend is to be found through a tracker project: not when you two are a team on that
   * project already, or could be on its repository (that offer does more).
   */
  private viaTracker(peerId: string, repo: string, prints: ReadonlySet<string>): boolean {
    const projectId = this.projectFor(repo);
    if (!projectId || this.teamedOn(peerId, projectId)) return false;
    const code = this.repoOf(projectId);
    return !code || !prints.has(fingerprint(pairKey(this.self, peerId), code));
  }

  /** Friends with a repository (or a tracker project) of this computer's that you aren't a team on yet: an offer each (once). */
  private findOffers(): void {
    let changed = false;
    const repos = new Map([...this.repos.values(), ...this.trackers.values()].map((r) => [r.key, r] as const));
    for (const [peerId, theirs] of this.account.theirs) {
      if (!this.deps.mesh.isFriend(peerId) || this.isMine(peerId)) continue;
      const prints = new Set(theirs.prints);
      const key = pairKey(this.self, peerId);
      for (const repo of repos.values()) {
        if (!prints.has(fingerprint(key, repo.key))) continue;
        if (this.linksIn(repo.key).some((l) => l.peerId === peerId)) continue;
        if (isTrackerKey(repo.key) && !this.viaTracker(peerId, repo.key, prints)) continue;
        // The same repository on two computers of yours is one team-up: the one that speaks for it finds it.
        if (!this.decides(repo.key, true)) continue;
        // Friends who are on the team already (through others): linked without asking, so knocking
        // and sharing a chat work between them too (BLG-510).
        if (this.rosters.of(repo.key)[peerId]?.on && this.linksIn(repo.key).length) {
          const rec = this.account.offer(peerId, repo.key);
          if (rec?.state === 'asked' && rec.auto) continue;
          const link = newLink();
          this.account.putOffer({ peerId, repo: repo.key, label: repo.label, state: 'asked', at: this.now(), link, auto: true });
          this.send(peerId, { k: 'invite', print: fingerprint(key, repo.key), link, project: this.projectName(this.projectFor(repo.key)!) });
          changed = true;
          continue;
        }
        if (this.account.offer(peerId, repo.key)) continue;
        this.notice(this.account.putOffer({ peerId, repo: repo.key, label: repo.label, state: 'found', at: this.now() }));
        changed = true;
      }
    }
    if (changed) this.publish();
  }

  private onInvite(from: string, print: string, link: string, theirProject: string, team?: readonly string[]): void {
    const repo = this.repoForPrint(from, print);
    // An invite for a team that's since been left, come late (a retry): it was answered back then.
    if (!repo || (this.account.gone.has(link) && !this.account.byId(link))) return;
    const project = this.projectNameOf(repo);
    const joined = this.linksIn(repo).find((l) => l.peerId === from);
    if (joined) {
      // Already a team (an accept of ours got lost): say it again.
      this.send(from, { k: 'accept', print, link: this.account.idsOf(joined.id).includes(link) ? link : joined.id, project });
      return;
    }
    // You two are a team on this project's repository: their board is on another project of theirs, and one team is enough.
    const here = isTrackerKey(repo) ? this.projectFor(repo) : undefined;
    if (here && this.teamedOn(from, here)) {
      this.send(from, { k: 'decline', print });
      return;
    }
    const rec = this.account.offer(from, repo);
    if (rec?.state === 'asked' && rec.link) {
      // Both said yes at once: the smaller id is the team's.
      const id = rec.link < link ? rec.link : link;
      this.send(from, { k: 'accept', print, link: id, project });
      this.join(from, repo, id, theirProject, rec.auto);
      return;
    }
    // A friend already on this team with me (through others): yes without asking (BLG-510).
    if (this.rosters.of(repo)[from]?.on && this.linksIn(repo).length) {
      this.send(from, { k: 'accept', print, link, project });
      this.join(from, repo, link, theirProject, true);
      return;
    }
    const offer = this.account.putOffer({ peerId: from, repo, label: this.labelOf(repo), state: 'invited', at: this.now(), link, theirProject: theirProject.slice(0, 200), ...(team?.length ? { team: team.slice(0, 50) } : {}) });
    this.publish();
    this.notice(offer);
  }

  private onAccept(from: string, print: string, link: string, theirProject: string): void {
    const repo = this.repoForPrint(from, print);
    if (!repo) return;
    const joined = this.linksIn(repo).find((l) => l.peerId === from);
    if (joined) return this.alsoKnown(joined, link);
    // An invite from before BLG-1484 is still keyed by where its project was: found by its link.
    const legacy = [...this.account.offers.values()].find((o) => !o.repo && !o.moved && o.peerId === from && o.state === 'asked' && o.link === link);
    if (legacy) this.account.moveOffer(legacy, { key: repo, label: this.labelOf(repo) });
    const rec = this.account.offer(from, repo);
    // An accept for a team that's since been left, come late while you ask again (BLG-721): not that team again.
    if (rec?.state !== 'asked' || this.account.gone.has(link)) {
      // We'd left (or never asked): they hear so.
      this.send(from, { k: 'leave', link });
      return;
    }
    this.join(from, repo, link, theirProject, rec.auto);
  }

  private onDecline(from: string, print: string): void {
    const repo = this.repoForPrint(from, print);
    if (!repo) return;
    const rec = this.account.offer(from, repo);
    if (rec?.state === 'invited') {
      // They took their invite back: it's a plain offer again.
      this.account.putOffer({ ...rec, state: 'found', link: undefined });
      this.publish();
      return;
    }
    if (rec?.state !== 'asked') return;
    this.account.putOffer({ ...rec, state: 'found', link: undefined, dismissed: true });
    this.publish();
    this.deps.toast?.(`${this.nameOf(from)} said not now to teaming up on ${this.labelOf(repo)}`, 'info');
  }

  // ------------------------------------------------------------------ projects and their repositories

  private projectName(projectId: string): string {
    return this.deps.store.getState().projects.find((p) => p.id === projectId)?.name ?? projectId;
  }

  /** A repository's project name as this computer has it (or its name). */
  private projectNameOf(repo: string): string {
    const projectId = this.projectFor(repo);
    return projectId ? this.projectName(projectId) : this.labelOf(repo);
  }

  /** The tracker project each board here syncs with. */
  private readTrackers(projects: readonly { readonly id: string }[]): Map<string, RepoRec> {
    return new Map(projects.flatMap((p) => {
      const r = this.deps.trackerOf?.(p.id);
      return r ? [[p.id, { key: r.key, label: r.label }] as const] : [];
    }));
  }

  /**
   * Boards here that stopped syncing with a tracker project (disconnected, or another one picked):
   * the team it carries is left, so teammates never wait for tasks that no longer come. Another
   * project here that syncs with it doesn't take the team over. Read from what's kept, so a
   * disconnect while friends were off counts too. A project that went keeps its team-up.
   */
  private leaveTrackers(next: ReadonlyMap<string, RepoRec>, projects: readonly { readonly id: string }[]): void {
    for (const [key, projectId] of [...this.account.pins]) {
      if (!isTrackerKey(key) || next.get(projectId)?.key === key || !projects.some((p) => p.id === projectId)) continue;
      const label = this.account.live().find((l) => l.repo === key)?.label ?? key;
      for (const o of [...this.account.offers.values()]) {
        if (o.repo !== key || o.moved || o.state === 'found') continue;
        this.send(o.peerId, { k: 'decline', print: fingerprint(pairKey(this.self, o.peerId), key) });
        this.account.putOffer({ ...o, state: 'found', link: undefined });
      }
      if (this.leaveLinks(key).length) this.deps.toast?.(`You left the team on ${label}: this board no longer syncs with it`, 'info');
    }
  }

  /** Which projects are on GitHub, and which sync with a tracker (asked again when either changes). Your other computers hear it. */
  async refreshRepos(): Promise<void> {
    const projects = this.deps.store.getState().projects.filter((p) => p.root);
    const next = new Map<string, RepoRec>();
    for (const p of projects) {
      const repo = await this.deps.repoOf(p.id).catch(() => undefined);
      const own = repo ? { key: repoKey(repo), label: repoLabel(repo) } : await this.deps.plasticOf?.(p.id).catch(() => undefined);
      const invited = this.deps.invitedOf?.(p.id);
      // Its repository came later: the team that began with an invitation goes on.
      const found = invited && (!own || this.account.live().some((l) => l.repo === invited.key)) ? invited : own;
      if (!found) continue;
      next.set(p.id, { key: found.key.slice(0, 400), label: found.label.slice(0, 200) });
    }
    if (this.stopped) return;
    const trackers = this.readTrackers(projects);
    const sameKeys = (a: ReadonlyMap<string, RepoRec>, b: ReadonlyMap<string, RepoRec>): boolean => a.size === b.size && [...a].every(([id, r]) => b.get(id)?.key === r.key);
    const same = this.reposReady && sameKeys(next, this.repos) && sameKeys(trackers, this.trackers);
    this.leaveTrackers(trackers, projects);
    this.repos = next;
    this.trackers = trackers;
    this.reposReady = true;
    const told = this.tellDevice();
    this.claim();
    // Before the team-ups: what's private and archived is known when tasks go to teammates.
    this.syncOwnBoards();
    this.syncParts();
    if (!same || told) {
      for (const peer of this.linkedFriends()) this.sendRepos(peer, true);
      this.findOffers();
    }
    this.publish();
  }

  private onAction(action: Action): void {
    // Connected to a tracker project, moved to another, or disconnected (every sync says it runs: only a change counts).
    const tracker = action.type === 'board_sync' && this.reposReady && this.deps.trackerOf?.(action.projectId)?.key !== this.trackers.get(action.projectId)?.key;
    if (action.type === 'projects' || tracker) {
      clearTimeout(this.reposTimer);
      this.reposTimer = setTimeout(() => void this.refreshRepos(), 500);
      this.reposTimer.unref?.();
    }
    if (action.type === 'net_summary') {
      // Another computer of yours may have joined your account.
      this.syncOwnBoards();
      this.publish();
    }
    for (const p of this.parts) p.onAction?.(action);
  }

  // ------------------------------------------------------------------ state

  /** Tell every screen (and the phone) what's what now. */
  publish(): void {
    if (this.stopped) return;
    const base = teamView(this.source(), this.deps.store.getState().projects.map((p) => p.id));
    let state: TeamState = { enabled: true, ...base, working: {}, waiting: {}, assigned: [], plans: [], planShares: {}, knocks: [], myKnocks: [] };
    for (const p of this.parts) state = { ...state, ...p.view?.() };
    const before = this.deps.store.getState().team;
    if (JSON.stringify(before) !== JSON.stringify(state)) this.deps.store.dispatch({ type: 'team_state', state });
  }

  /** What the views are made of (team-view.ts): this computer's projects. */
  private source(): ViewSource {
    const { mesh } = this.deps;
    const offers = [...this.account.offers.values()].flatMap((o) => {
      const projectId = o.repo && !o.moved ? this.projectFor(o.repo) : undefined;
      return projectId ? [{ ...o, projectId }] : [];
    });
    const theirs = new Map([...this.account.theirs].map(([p, t]) => [p, new Set(t.prints)] as const));
    return {
      self: this.self,
      offers,
      links: this.allLinks(),
      recs: (ref) => this.recsOf(ref).filter((r) => !isTrackerKey(r.key) || this.projectFor(r.key) === ref),
      theirs,
      isFriend: (p) => mesh.isFriend(p),
      nameFor: (p) => mesh.nameFor(p),
      members: (ref) => this.membersOf(ref),
      sharesRepo: (ref, peerId) => Boolean(this.rosters.of(this.repoOf(ref) ?? '')[peerId]?.on),
      teamNames: (ref) => this.teamNames(ref),
      projectName: (ref) => this.projectName(ref),
    };
  }
}
