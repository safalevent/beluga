import { parseJiraKey, parseYouTrackKey } from '../../shared/tracker-keys.js';
import { PROVIDER_INFO, type SyncProvider } from '../board/model.js';
import type { RepoRec } from './account.js';
import type { TeamMsg } from './protocol.js';

/**
 * A team made through a tracker (BLG-1942): two friends whose boards sync with the same Linear team,
 * Jira project or YouTrack project. It's found and kept like a repository's team, under a key of its
 * own: "tracker:<kind>:<where>:<id there>". No repository's key starts so (those start with a host,
 * or "plastic-guid:").
 *
 * The two may have different code, so such a team keeps only the board in step: tasks, who they're
 * for, and who works on them. Env files, plans, the project's context and knocks on worktrees belong
 * to a repository, and never go over one of its links, whoever asks (`onTrackerTeam`).
 */

const PREFIX = 'tracker:';

export const isTrackerKey = (key: string | undefined): boolean => Boolean(key?.startsWith(PREFIX));

/**
 * A team on a tracker project is carried by the one project you said yes on, on that computer: another
 * project (or computer) of yours that syncs with it too never shares its own board by itself. The
 * computer that carries it says so to your others, beside its repositories, under this key.
 */
export const carryKey = (key: string): string => `carries:${key}`.slice(0, 400);
export const isCarryKey = (key: string): boolean => key.startsWith('carries:');

/** What a board syncs with, as the sync keeps it. */
export interface TrackedBoard {
  readonly provider: SyncProvider;
  readonly key: string;
  readonly teamId: string;
  readonly team: string;
}

/** Where a tracker's ids count: Linear's are unique everywhere, the others' only on their own site. */
function placeOf(b: Pick<TrackedBoard, 'provider' | 'key'>): string | undefined {
  switch (b.provider) {
    case 'linear':
      return 'linear.app';
    case 'jira':
      return parseJiraKey(b.key)?.site.replace(/^https?:\/\//, '');
    case 'youtrack':
      return parseYouTrackKey(b.key)?.site.replace(/^https?:\/\//, '');
  }
}

/** The team key and name of what a board syncs with ("Platform in Jira"); undefined: its key isn't whole. */
export function trackerRec(b: TrackedBoard): RepoRec | undefined {
  const place = placeOf(b);
  if (!place || !b.teamId) return undefined;
  return { key: `${PREFIX}${b.provider}:${place.toLowerCase()}:${b.teamId}`.slice(0, 400), label: `${b.team} in ${PROVIDER_INFO[b.provider].label}`.slice(0, 200) };
}

/** What may go over a tracker team's link: finding each other, the roster, and the board. */
const ALLOWED: ReadonlySet<TeamMsg['k']> = new Set<TeamMsg['k']>(['repos', 'invite', 'accept', 'decline', 'leave', 'removed', 'roster', 'befriend', 'ops', 'digest', 'sums']);
export const onTrackerTeam = (k: TeamMsg['k']): boolean => ALLOWED.has(k);
