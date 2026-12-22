import { describe, expect, it } from 'vitest';
import { type BoardPerson, type LeaderboardView, boardDaysOf, boardTokenTotal, boardTokensOf, boardTotals } from '../src/shared/leaderboard.js';
import { EMPTY_STATS, type StatsSnapshot, statDay } from '../src/shared/stats.js';
import { boardRows, dayTokenPoints, racesOf } from '../packages/mac/src/views/usage/leaderboard-model.js';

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

  it('sums tokens a day over projects and agents, the last 400 days only', () => {
    const stats: StatsSnapshot = {
      ...EMPTY_STATS,
      days: {
        [day(0)]: { '/a': { claude: { tokens: 1_000, chars: 5 }, codex: { tokens: 500 } }, '/b': { claude: { tokens: 250 } } },
        [day(1)]: { '/a': { claude: { chars: 9 } } },
        [day(20)]: { '/a': { claude: { tokens: 4_000 } } },
        [day(500)]: { '/a': { claude: { tokens: 7 } } },
      },
    };
    const tokens = boardTokensOf(stats, NOW);
    expect(tokens).toEqual({ [day(20)]: 4_000, [day(0)]: 1_750 });
    expect(boardTokenTotal(tokens, 'week', NOW)).toBe(1_750);
    expect(boardTokenTotal(tokens, 'month', NOW)).toBe(5_750);
    expect(boardTokenTotal(undefined, 'year', NOW)).toBe(0);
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

  it('races tokens spent too, and leaves out friends whose Beluga sends none', () => {
    const withTokens = (p: BoardPerson, n: number): BoardPerson => ({ ...p, tokens: { [day(1)]: n } });
    const tv: LeaderboardView = {
      network: true,
      people: [withTokens(person('kay', [1000, 2, 3_600_000], true), 2_000_000), withTokens(person('bob', [2400, 4, 1_800_000]), 6_000_000), person('mia', [500, 0, 7_200_000])],
    };
    const tokens = racesOf(tv, 'week', NOW).find((r) => r.metric === 'tokens')!;
    expect(tokens.lanes.map((l) => [l.person.name, l.value])).toEqual([
      ['bob', 6_000_000],
      ['kay', 2_000_000],
    ]);
    expect(tokens.headline).toBe('bob spent 3× as many tokens as you');
    expect(racesOf(tv, 'week', NOW).find((r) => r.metric === 'chars')!.lanes).toHaveLength(3);
    const rows = boardRows(tv, 'week', NOW);
    expect(rows.find((r) => r.person.name === 'mia')!.parts.tokens).toBe(0);
    expect(rows.find((r) => r.person.name === 'bob')!.parts.tokens).toBeCloseTo(dayTokenPoints(6_000_000));
  });
});
