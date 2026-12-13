import { describe, expect, it } from 'vitest';
import { type BoardPerson, type LeaderboardView, boardDaysOf, boardTokenTotal, boardTokensOf, boardTotals } from '../src/shared/leaderboard.js';
import { EMPTY_STATS, type StatsSnapshot, statDay } from '../src/shared/stats.js';
import { boardRows, dayTokenPoints, hasFriends, headlineOf, markKinds, pointsOf, racesOf, shortList, times, tokenPointsOf } from '../packages/mac/src/views/usage/leaderboard-model.js';
import { compact } from '../packages/mac/src/views/usage/usage-model.js';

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

  it('has nothing to show without friends', () => {
    expect(hasFriends({ network: true, people: [person('kay', [1, 0, 0], true)] })).toBe(false);
    expect(hasFriends(view)).toBe(true);
  });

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

  it("never lowers your points when a friend does more: they can only pass you", () => {
    const mine = boardRows(view, 'week', NOW).find((r) => r.person.me)!;
    const busier: LeaderboardView = { ...view, people: view.people.map((p) => (p.name === 'bob' ? person('bob', [24_000, 20, 36_000_000]) : p)) };
    const after = boardRows(busier, 'week', NOW).find((r) => r.person.me)!;
    expect(after.points).toBe(mine.points);
    expect(after.parts).toEqual(mine.parts);
  });

  it('has no limit: more work is always more points', () => {
    expect(pointsOf({ chars: 1_000_000, prs: 100, agentMs: 86_400_000 })).toEqual({ chars: 4000, prs: 500, agentMs: 72 });
    expect(pointsOf({ chars: 0, prs: 0, agentMs: 0 })).toEqual({ chars: 0, prs: 0, agentMs: 0 });
  });

  it('shares a place between people level on points', () => {
    const rows = boardRows({ network: true, people: [person('kay', [10, 1, 10], true), person('bob', [10, 1, 10])] }, 'week', NOW);
    expect(rows.map((r) => r.place)).toEqual([1, 1]);
  });

  it('races each number, most first, and says how much more than you', () => {
    const races = racesOf(view, 'week', NOW);
    const chars = races.find((r) => r.metric === 'chars')!;
    expect(chars.lanes.map((l) => l.person.name)).toEqual(['bob', 'kay', 'mia']);
    expect(chars.lanes[0]!.of).toBe(1);
    expect(chars.lanes[0]!.vsYou).toBeCloseTo(2.4);
    expect(chars.lanes[1]!.vsYou).toBeUndefined();
    expect(chars.headline).toBe('bob wrote 2.4× as much as you');
    const time = races.find((r) => r.metric === 'agentMs')!;
    expect(time.headline).toBe('mia kept agents working 2× as long as you');
    const prs = races.find((r) => r.metric === 'prs')!;
    expect(prs.headline).toBe('bob merged 2× as many as you');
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

  it('gives tokens points that grow slowly: each 10× more adds about 12 a day, so billions never drown the rest', () => {
    expect(dayTokenPoints(0)).toBe(0);
    expect(dayTokenPoints(5_000_000)).toBeCloseTo(9.3, 1);
    expect(dayTokenPoints(100_000_000)).toBeCloseTo(24, 0);
    expect(dayTokenPoints(2_000_000_000)).toBeCloseTo(39.6, 1);
    // 400× the tokens is about 4× the points; a working day's other numbers (10k characters, 6 agent hours, 3 PRs) give 73.
    expect(dayTokenPoints(2_000_000_000) / dayTokenPoints(5_000_000)).toBeLessThan(4.5);
    const work = pointsOf({ chars: 10_000, prs: 3, agentMs: 6 * 3_600_000 });
    expect(work.chars + work.prs + work.agentMs).toBe(73);
    // Counted a day at a time: a week of billions is a week of ~40.
    const week = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((ago) => [day(ago), 2_000_000_000]));
    expect(tokenPointsOf(week, 'week', NOW)).toBeCloseTo(7 * dayTokenPoints(2_000_000_000));
    expect(tokenPointsOf(undefined, 'week', NOW)).toBe(0);
  });

  it('writes billions and trillions short', () => {
    expect(compact(2_000_000_000)).toBe('2B');
    expect(compact(2_430_000_000)).toBe('2.4B');
    expect(compact(999_600_000)).toBe('1B');
    expect(compact(12_400_000_000)).toBe('12B');
    expect(compact(1_100_000_000_000)).toBe('1.1T');
    expect(compact(45_000_000)).toBe('45M');
  });

  it('says it plainly when you lead, nobody did anything, or only one did', () => {
    const lane = (name: string, value: number, me = false) => ({ person: person(name, [0, 0, 0], me), value, of: 0 });
    expect(headlineOf('chars', [lane('kay', 30, true), lane('bob', 10)])).toBe('You lead: 3× bob');
    expect(headlineOf('chars', [lane('kay', 0, true), lane('bob', 0)])).toBe('Nobody yet in this stretch');
    expect(headlineOf('prs', [lane('bob', 3), lane('kay', 0, true)])).toBe('Only bob so far');
    expect(headlineOf('prs', [lane('bob', 3), lane('kay', 3, true)])).toBe('bob and you are level');
    expect(headlineOf('prs', [lane('bob', 6), lane('mia', 3), lane('kay', 0, true)])).toBe('bob leads: 2× mia');
  });

  it('writes ratios short', () => {
    expect(times(2.43)).toBe('2.4×');
    expect(times(2)).toBe('2×');
    expect(times(12.6)).toBe('13×');
  });

  it('with many friends, shows the first few and you after a jump', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ person: person(`p${i}`, [1, 0, 0], i === 14) }));
    const short = shortList(items, 8);
    expect(short.shown.map((x) => x.person.name)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p14']);
    expect(short).toMatchObject({ hidden: 12, gap: true });
    const near = shortList(items.map((x, i) => ({ person: person(`p${i}`, [1, 0, 0], i === 3) })), 8);
    expect(near.shown.map((x) => x.person.name)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
    expect(near.gap).toBe(false);
    expect(shortList(items.slice(0, 5), 8)).toMatchObject({ hidden: 0, gap: false });
  });

  it('puts faces on the shared line only where there is room, five at most, the leader and you always', () => {
    const lane = (name: string, of: number, me = false) => ({ person: person(name, [0, 0, 0], me), value: of, of });
    const lanes = [lane('a', 1), lane('b', 0.98), lane('c', 0.8), lane('d', 0.6), lane('me', 0.59, true), lane('e', 0.4), lane('f', 0.2), lane('g', 0.05)];
    const kinds = markKinds(lanes);
    const faces = lanes.filter((l) => kinds.get(l.person.peerId) === 'face').map((l) => l.person.name);
    expect(faces).toEqual(['a', 'c', 'me', 'e', 'f']);
    expect(kinds.get(lanes[1]!.person.peerId)).toBe('dot');
    expect(kinds.get(lanes[3]!.person.peerId)).toBe('dot');
  });
});
