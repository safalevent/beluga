import type { Sorting } from '../../shared/sorting.js';
import type { DomainState } from '../store.js';
import { familyHolds } from '../threads/family.js';
import { triageFacts } from './facts.js';
import { triageKey } from './model.js';

/**
 * Which of your chats archive by themselves now: settled for more than `archiveSettledDays` days
 * (0: never). Only your own chats and worktrees: a friend's chat isn't yours to put away, and a
 * plan's row follows its plan. A thread follows its chat, so it never goes alone. A running turn
 * waits, and so does a thread that works or needs you. It reads only state, like autoSettle.
 */

const DAY_MS = 86_400_000;

/** The workspace ids to archive. `sortingOf`: as in autoSettle. */
export function autoArchive(state: DomainState, now: number, sortingOf: (key: string) => Sorting = () => state.prefs): readonly string[] {
  const due = (key: string, at: number): boolean => {
    const s = sortingOf(key);
    return s.chatCategories && s.archiveSettledDays > 0 && now - at > s.archiveSettledDays * DAY_MS;
  };
  return Object.entries(state.triage)
    .filter(([key, record]) => record.settled !== undefined && due(key, record.settled.at) && isOwn(state, key) && !isKept(state, key) && !triageFacts(state, key).working && !familyHolds(state, key.slice(3)))
    .map(([key]) => key.slice(3));
}

/** You asked to keep it (Keep): never put away by itself. */
const isKept = (state: DomainState, key: string): boolean => state.projects.some((p) => p.workspaces.some((w) => `ws:${w.id}` === key && w.stay !== undefined));

const isOwn = (state: DomainState, key: string): boolean => key.startsWith('ws:') && triageKey(state, key) === key && state.projects.some((p) => p.workspaces.some((w) => `ws:${w.id}` === key));
