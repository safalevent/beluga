import { fingerprint, pairKey } from './fingerprint.js';
import type { ProjectTeam, TeamOffer, TeamState, Teammate } from './model.js';
import type { Member } from './roster.js';
import { isTrackerKey } from './tracker-key.js';

/**
 * What the screens of one computer of yours show of your team-ups: offers for its projects, the team
 * of each project, and who could still be asked. Team-ups are your account's, by repository
 * (account.ts, BLG-1484), so every computer that has the repository shows the same team.
 */

export interface ViewOffer {
  readonly peerId: string;
  /** What it's on: a repository's key, or a tracker project's (tracker-key.ts). */
  readonly repo?: string;
  readonly projectId: string;
  readonly state: TeamOffer['state'];
  readonly at: number;
  readonly dismissed?: boolean;
  readonly auto?: boolean;
  readonly team?: readonly string[];
}

export interface ViewLink {
  readonly id: string;
  readonly repo: string;
  readonly peerId: string;
  readonly projectId: string;
  readonly theirProject: string;
  readonly since: number;
}

type Invitable = Array<{ peerId: string; name: string; state?: TeamOffer['state']; tracker?: true }>;

export interface ViewSource {
  readonly self: string;
  readonly offers: readonly ViewOffer[];
  /** The links of this computer's projects. */
  readonly links: readonly ViewLink[];
  /** What a project can be a team on: its repository, then its tracker project. */
  recs(ref: string): ReadonlyArray<{ readonly key: string; readonly label: string }>;
  /** What each friend's Mac sent: fingerprints of its repositories. */
  readonly theirs: ReadonlyMap<string, ReadonlySet<string>>;
  isFriend(peerId: string): boolean;
  nameFor(peerId: string): string;
  /** Who's on a project's team (not me). */
  members(ref: string): readonly Member[];
  /** Whether someone is on this project's team through its repository (not only its tracker). */
  sharesRepo(ref: string, peerId: string): boolean;
  teamNames(ref: string): string[];
  projectName(ref: string): string;
}

/** Friends who have this project's repository or tracker project and aren't on its team (an invite you sent: asked). */
export function invitable(src: ViewSource, ref: string, on: ReadonlySet<string>): Invitable {
  const recs = src.recs(ref);
  const out: Invitable = [];
  for (const [peerId, prints] of src.theirs) {
    if (on.has(peerId) || !src.isFriend(peerId)) continue;
    const key = pairKey(src.self, peerId);
    const shared = recs.find((r) => prints.has(fingerprint(key, r.key)));
    if (!shared) continue;
    const asked = src.offers.some((o) => o.peerId === peerId && o.projectId === ref && o.state === 'asked');
    out.push({ peerId, name: src.nameFor(peerId), ...(asked ? { state: 'asked' as const } : {}), ...(isTrackerKey(shared.key) ? { tracker: true as const } : {}) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The view for this computer's projects `refs`. */
export function teamView(src: ViewSource, refs: readonly string[], out: (ref: string) => string = (ref) => ref): Pick<TeamState, 'offers' | 'teams' | 'teamUp'> {
  const wanted = new Set(refs);
  const labelOf = (o: ViewOffer): string | undefined => src.recs(o.projectId).find((r) => r.key === o.repo)?.label;
  // One offer per friend and project: the one that waits for an answer, then the repository's (it does more).
  const rank = (o: ViewOffer): number => (o.state === 'invited' ? 0 : o.state === 'asked' ? 2 : 4) + (isTrackerKey(o.repo) ? 1 : 0);
  const shown = src.offers.filter((o) => !o.dismissed && !o.auto && wanted.has(o.projectId) && src.isFriend(o.peerId) && labelOf(o) !== undefined);
  const offers: TeamOffer[] = shown
    .filter((o) => !shown.some((x) => x !== o && x.peerId === o.peerId && x.projectId === o.projectId && rank(x) < rank(o)))
    .map((o) => {
      // Invited: who's on their team. Otherwise: who's on yours (you'd bring them in).
      const team = o.state === 'invited' ? o.team : src.teamNames(o.projectId);
      return { peerId: o.peerId, name: src.nameFor(o.peerId), projectId: out(o.projectId), repo: labelOf(o)!, ...(isTrackerKey(o.repo) ? { tracker: true as const } : {}), state: o.state, at: o.at, ...(team?.length ? { team: [...team] } : {}) };
    });
  const teams: Record<string, ProjectTeam> = {};
  for (const ref of wanted) {
    const source = ref;
    if (!src.links.some((l) => l.projectId === ref)) continue;
    // A team is the whole group (BLG-510): your own links, and whoever the roster says is on it through them.
    // Each person once, whatever links there are.
    const direct = [...new Map(src.links.filter((l) => l.projectId === source).sort((a, b) => b.since - a.since).map((l) => [l.peerId, l])).values()].map((l) => ({ peerId: l.peerId, name: src.nameFor(l.peerId), since: l.since }));
    const seen = new Set(direct.map((m) => m.peerId));
    const through = src.members(source).filter((m) => !seen.has(m.peerId));
    const mates: Teammate[] = [...direct, ...through.map((m) => ({ peerId: m.peerId, name: src.isFriend(m.peerId) ? src.nameFor(m.peerId) : m.name, since: m.since, indirect: true as const }))]
      .sort((a, b) => a.since - b.since)
      // On it only through the tracker: they may not have the code.
      .map((m) => (src.sharesRepo(ref, m.peerId) ? m : { ...m, tasksOnly: true as const }));
    const recs = src.recs(ref);
    const on = mates.every((m) => m.tasksOnly) ? recs.find((r) => isTrackerKey(r.key)) : recs[0];
    const asked = invitable(src, source, new Set(mates.map((m) => m.peerId)));
    teams[out(ref)] = { projectId: out(ref), repo: on?.label ?? src.projectName(source), mates, ...(asked.length ? { invitable: asked } : {}) };
  }
  // Projects with no team yet: friends with the repository can still be asked, offer or not (BLG-1039).
  const teamUp = Object.fromEntries(
    [...wanted].filter((ref) => src.recs(ref).length && !teams[out(ref)]).flatMap((ref) => {
      const friends = invitable(src, ref, new Set());
      return friends.length ? [[out(ref), friends]] : [];
    }),
  );
  return { offers, teams, ...(Object.keys(teamUp).length ? { teamUp } : {}) };
}
