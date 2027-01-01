import { describe, expect, it } from 'vitest';
import { type BoardPerson, type LeaderboardView, boardDaysOf, boardDictationOf, boardTotals } from '../src/shared/leaderboard.js';
import { EMPTY_STATS, type StatsSnapshot, statDay } from '../src/shared/stats.js';
import { dictationBoard } from '../packages/mac/src/views/usage/dictation-model.js';
import { boardRows } from '../packages/mac/src/views/usage/leaderboard-model.js';

const NOW = new Date(2026, 10, 10, 15).getTime();
const day = (ago: number): string => statDay(new Date(2026, 10, 10 - ago, 12).getTime());
const at = (ago: number): number => new Date(2026, 10, 10 - ago, 12).getTime();

describe('your days for the board', () => {
  it('sums characters and agent time over projects and agents, and counts merged PRs by the day they merged', () => {
    const stats: StatsSnapshot = {
      ...EMPTY_STATS,
      days: {
        [day(0)]: { '/a': { claude: { chars: 100, agentMs: 60_000, prompts: 2 }, codex: { chars: 50 } }, '/b': { claude: { agentMs: 30_000 } } },
        [day(1)]: { '/a': { '': { pasted: 900 } } },
        [day(500)]: { '/a': { claude: { chars: 7 } } },
      },
      prs: {
        'a#1': { project: '/a', agent: 'claude', number: 1, opened: at(3), merged: at(0), added: 1, removed: 0 },
        'a#2': { project: '/a', agent: 'claude', number: 2, opened: at(3), added: 1, removed: 0 },
      },
    };
    const days = boardDaysOf(stats, NOW);
    expect(days).toEqual({ [day(0)]: [150, 1, 90_000] });
    expect(boardTotals(days, 'week', NOW)).toEqual({ chars: 150, prs: 1, agentMs: 90_000 });
    expect(boardTotals({ [day(10)]: [5, 0, 0] }, 'week', NOW).chars).toBe(0);
    expect(boardTotals({ [day(10)]: [5, 0, 0] }, 'month', NOW).chars).toBe(5);
  });
});

const person = (name: string, d: [number, number, number] | undefined, me = false): BoardPerson => ({
  peerId: name.padEnd(32, 'x'),
  name,
  ...(me ? { me: true as const } : {}),
  ...(d ? { days: { [day(1)]: d } } : {}),
});

describe('the board', () => {
  const view: LeaderboardView = {
    network: true,
    people: [person('kay', [1000, 2, 3_600_000], true), person('bob', [2400, 4, 1_800_000]), person('mia', [500, 0, 7_200_000]), person('ata', undefined)],
  };

  it('gives fixed points per unit of work, and places people by them', () => {
    const rows = boardRows(view, 'week', NOW);
    const by = Object.fromEntries(rows.map((r) => [r.person.name, r]));
    // 1 point per 250 characters, 5 per PR, 1 per 20 agent minutes.
    // bob: 9.6 + 20 + 1.5; kay: 4 + 10 + 3; mia: 2 + 0 + 6.
    expect(by.bob!.points).toBeCloseTo(31.1);
    expect(by.kay!.points).toBeCloseTo(17);
    expect(by.mia!.points).toBeCloseTo(8);
    expect(by.bob!.parts).toEqual({ chars: 9.6, prs: 20, agentMs: 1.5, tokens: 0 });
    expect(rows.map((r) => r.person.name)).toEqual(['bob', 'kay', 'mia', 'ata']);
    expect(rows.map((r) => r.place)).toEqual([1, 2, 3, 4]);
    expect(by.ata!.waiting).toBe(true);
  });
});

describe('who dictated how long', () => {
  it('sums the range, and keeps "none" apart from "not known"', () => {
    const mine = boardDictationOf({ ...EMPTY_STATS, days: { [day(0)]: { '/a': { claude: { dictationMs: 60_000 } }, '/b': { codex: { dictationMs: 30_000 } } }, [day(10)]: { '/a': { '': { dictationMs: 5_000 } } } } }, NOW);
    const view: LeaderboardView = {
      network: true,
      people: [{ ...person('kay', [1, 0, 0], true), dictation: mine }, { ...person('bob', [1, 0, 0]), dictation: { [day(1)]: 120_000 } }, { ...person('mia', [1, 0, 0]), dictation: {} }, person('ata', [1, 0, 0])],
    };
    const week = dictationBoard(view, 'week', NOW);
    expect(week.rows.map((r) => [r.person.name, r.ms])).toEqual([['bob', 120_000], ['kay', 90_000], ['mia', 0]]);
    expect(week.unknown).toEqual(['ata']);
    expect(dictationBoard(view, 'month', NOW).rows[1]!.ms).toBe(95_000);
  });
});
