import type { BelugaInfo } from '../../net/mesh/features.js';
import { type HubState, isHereRef, refOf, splitRef } from './account.js';
import { fingerprint, pairKey } from './fingerprint.js';
import type { ProjectTeam, TeamOffer, TeamState } from './model.js';
import type { Member, Roster } from './roster.js';

/**
 * What the screens of one computer of yours show of your team-ups (BLG-1476): offers for its
 * projects, the team of each project, and who could still be asked. A project that has no link of
 * its own shows the team of the same repository on another computer of yours, so every computer
 * that has the project shows the same team.
 */

export interface ViewOffer {
  readonly peerId: string;
  readonly projectId: string;
  readonly state: TeamOffer['state'];
  readonly at: number;
  readonly dismissed?: boolean;
  readonly auto?: boolean;
  readonly team?: readonly string[];
}

export interface ViewLink {
  readonly id: string;
  readonly peerId: string;
  readonly projectId: string;
  readonly theirProject: string;
  readonly since: number;
}

type Invitable = Array<{ peerId: string; name: string; state?: TeamOffer['state'] }>;

export interface ViewSource {
  readonly self: string;
  readonly offers: readonly ViewOffer[];
  /** Every link of your account's. */
  readonly links: readonly ViewLink[];
  readonly repos: ReadonlyMap<string, { readonly key: string; readonly label: string }>;
  /** What each friend's Mac sent: fingerprints of its repositories. */
  readonly theirs: ReadonlyMap<string, ReadonlySet<string>>;
  isFriend(peerId: string): boolean;
  nameFor(peerId: string): string;
  /** Who's on a project's team (not me). */
  members(ref: string): readonly Member[];
  roster(ref: string): Roster;
  teamNames(ref: string): string[];
  projectName(ref: string): string;
}

/** Friends whose Mac has this project's repository and who aren't on its team (an invite you sent: asked). */
export function invitable(src: ViewSource, ref: string, on: ReadonlySet<string>): Invitable {
  const repo = src.repos.get(ref);
  if (!repo) return [];
  const out: Invitable = [];
  for (const [peerId, prints] of src.theirs) {
    if (on.has(peerId) || !src.isFriend(peerId) || !prints.has(fingerprint(pairKey(src.self, peerId), repo.key))) continue;
    const rec = src.offers.find((o) => o.peerId === peerId && o.projectId === ref);
    out.push({ peerId, name: src.nameFor(peerId), ...(rec?.state === 'asked' ? { state: 'asked' as const } : {}) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The view for this computer (`machine` none: its own projects, `projects` from its store) or for
 * another computer of yours (`projects`: what it said it has), keyed as that computer keys them.
 */
export function viewOf(src: ViewSource, here: string | undefined, machine: string | undefined, projects: readonly string[]): Pick<TeamState, 'offers' | 'teams' | 'teamUp'> {
  const mine = (ref: string): boolean => (machine ? !isHereRef(ref) && splitRef(here, ref).machine === machine : isHereRef(ref));
  const own = machine ? projects.map((id) => refOf(here, machine, id)) : projects;
  const refs = [...new Set([...own, ...src.links.map((l) => l.projectId).filter(mine)])];
  return teamView(src, refs, machine ? (ref) => splitRef(here, ref).projectId : (ref) => ref);
}

export interface HubFriend {
  readonly peerId: string;
  linked(peerId: string): boolean;
  beluga(peerId: string): BelugaInfo | undefined;
}

/** What another computer of yours should have (account.ts): its links and rosters, who your friends are, and its view. */
export function hubStateFor(src: ViewSource, here: string | undefined, machine: string, projects: readonly string[], friends: readonly string[], mesh: Omit<HubFriend, 'peerId'> & { readonly mailAfterMs?: number | undefined }): Omit<HubState, 't'> {
  const links = src.links.filter((l) => !isHereRef(l.projectId) && splitRef(here, l.projectId).machine === machine);
  const local = (ref: string): string => splitRef(here, ref).projectId;
  const view = viewOf(src, here, machine, projects);
  return {
    self: src.self,
    friends: friends.slice(0, 5_000).map((peerId) => {
      const beluga = mesh.beluga(peerId);
      return { peerId, name: src.nameFor(peerId).slice(0, 200), linked: mesh.linked(peerId), ...(beluga ? { beluga: { version: beluga.version.slice(0, 80), can: beluga.can.slice(0, 200) } } : {}) };
    }),
    ...(mesh.mailAfterMs === undefined ? {} : { mailAfterMs: mesh.mailAfterMs }),
    links: links.map((l) => ({ id: l.id, peerId: l.peerId, projectId: local(l.projectId), theirProject: l.theirProject, since: l.since })),
    rosters: Object.fromEntries([...new Set(links.map((l) => l.projectId))].map((ref) => [local(ref), Object.values(src.roster(ref)).slice(0, 200)])),
    offers: [...view.offers],
    teams: view.teams,
    ...(view.teamUp ? { teamUp: view.teamUp } : {}),
  };
}

/** The view for the projects `refs` (keys as the hub has them), each said as `out` names it there. */
export function teamView(src: ViewSource, refs: readonly string[], out: (ref: string) => string): Pick<TeamState, 'offers' | 'teams' | 'teamUp'> {
  const wanted = new Set(refs);
  const offers: TeamOffer[] = src.offers
    .filter((o) => !o.dismissed && !o.auto && wanted.has(o.projectId) && src.isFriend(o.peerId) && src.repos.has(o.projectId))
    .map((o) => {
      // Invited: who's on their team. Otherwise: who's on yours (you'd bring them in).
      const team = o.state === 'invited' ? o.team : src.teamNames(o.projectId);
      return { peerId: o.peerId, name: src.nameFor(o.peerId), projectId: out(o.projectId), repo: src.repos.get(o.projectId)!.label, state: o.state, at: o.at, ...(team?.length ? { team: [...team] } : {}) };
    });
  const teams: Record<string, ProjectTeam> = {};
  for (const ref of wanted) {
    const source = teamSource(src, ref);
    if (!source) continue;
    // A team is the whole group (BLG-510): your own links, and whoever the roster says is on it through them.
    const direct = src.links.filter((l) => l.projectId === source).map((l) => ({ peerId: l.peerId, name: src.nameFor(l.peerId), since: l.since }));
    const seen = new Set(direct.map((m) => m.peerId));
    const through = src.members(source).filter((m) => !seen.has(m.peerId));
    const mates = [...direct, ...through.map((m) => ({ peerId: m.peerId, name: src.isFriend(m.peerId) ? src.nameFor(m.peerId) : m.name, since: m.since, indirect: true as const }))].sort((a, b) => a.since - b.since);
    const asked = invitable(src, source, new Set(mates.map((m) => m.peerId)));
    teams[out(ref)] = { projectId: out(ref), repo: src.repos.get(ref)?.label ?? src.repos.get(source)?.label ?? src.projectName(source), mates, ...(asked.length ? { invitable: asked } : {}) };
  }
  // Projects with no team yet: friends with the repository can still be asked, offer or not (BLG-1039).
  const teamUp = Object.fromEntries(
    [...wanted].filter((ref) => src.repos.has(ref) && !teams[out(ref)]).flatMap((ref) => {
      const friends = invitable(src, ref, new Set());
      return friends.length ? [[out(ref), friends]] : [];
    }),
  );
  return { offers, teams, ...(Object.keys(teamUp).length ? { teamUp } : {}) };
}

/** The project whose links make this project's team: its own, or the same repository's on another computer of yours. */
export function teamSource(src: Pick<ViewSource, 'links' | 'repos'>, ref: string): string | undefined {
  if (src.links.some((l) => l.projectId === ref)) return ref;
  const key = src.repos.get(ref)?.key;
  return key ? src.links.find((l) => src.repos.get(l.projectId)?.key === key)?.projectId : undefined;
}
