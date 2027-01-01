import { type BoardPerson, type BoardRange, type LeaderboardView, boardDailyTotal } from '../../../../../src/shared/leaderboard.js';

/** How long you and your friends dictated, for its own section beside the leaderboard: no points, no places. */

export interface Dictated {
  readonly person: BoardPerson;
  readonly ms: number;
}

export interface DictationBoard {
  /** Everyone whose minutes are known, longest first. */
  readonly rows: readonly Dictated[];
  /** Friends whose minutes haven't come (an older Beluga, or not online together since): unknown, never zero. */
  readonly unknown: readonly string[];
}

export function dictationBoard(view: LeaderboardView, range: BoardRange, now: number): DictationBoard {
  const rows = view.people
    .filter((p) => p.dictation)
    .map((person): Dictated => ({ person, ms: boardDailyTotal(person.dictation, range, now) }))
    .sort((a, b) => b.ms - a.ms || (a.person.me ? -1 : b.person.me ? 1 : a.person.name.localeCompare(b.person.name)));
  return { rows, unknown: view.people.filter((p) => !p.me && !p.dictation).map((p) => p.name) };
}
