import { describe, expect, it } from 'vitest';
import { MARKS_SHOWN, stripOf } from '../packages/mac/src/sentinel/run-strip.js';
import type { RunSummary, Sentinel, SentinelState } from '../src/core/sentinel/model.js';

/** The day strip above the sentinel list: what ran in the last 24 hours, and what runs in the next 12. */

const NOW = new Date(2026, 11, 23, 14, 10).getTime();
const HOUR = 3_600_000;
const sentinel = (id: string, over: Partial<Sentinel> = {}): Sentinel => ({ id, name: id, paused: false, trigger: { kind: 'manual' }, steps: [], ...over }) as unknown as Sentinel;
const run = (id: string, sentinelId: string, startedAt: number, state: RunSummary['state'] = 'done'): RunSummary => ({ id, sentinelId, startedAt, state, headline: 'ok', steps: [] }) as unknown as RunSummary;
const at = (items: Sentinel[], runs: RunSummary[], nextAt: Record<string, number> = {}): Pick<SentinelState, 'items' | 'runs' | 'nextAt'> => ({ items, runs, nextAt });

describe('the day strip', () => {
  it('has the last 24 hours only, and counts what failed', () => {
    const s = stripOf(at([sentinel('a')], [run('old', 'a', NOW - 30 * HOUR), run('r1', 'a', NOW - 3 * HOUR), run('r2', 'a', NOW - HOUR, 'failed'), run('gone', 'deleted', NOW - HOUR)]), NOW);
    expect(s.slots.flatMap((x) => x.marks.map((m) => m.runId))).toEqual(['r1', 'r2']);
    expect([s.ran, s.failed, s.ahead]).toEqual([2, 1, 0]);
    // Before now, in order, on the strip.
    expect(s.slots[0]!.x).toBeLessThan(s.slots[1]!.x);
    expect(s.slots[1]!.x).toBeLessThan(s.now);
  });

  it('works out every scheduled run ahead; a paused one has none, and a factory’s only the one it said', () => {
    const trigger = { kind: 'schedule', every: 'hours', hours: 3, at: '00:00', missed: 'skip' } as const;
    const next = new Date(2026, 11, 23, 15, 0).getTime();
    const items = [sentinel('mine', { trigger }), sentinel('off', { trigger, paused: true }), sentinel('there', { trigger, from: { factory: 'f', name: 'box', mine: true } as Sentinel['from'] })];
    const s = stripOf(at(items, [], { mine: next, off: next, there: next }), NOW);
    const of = (id: string): number[] => s.slots.flatMap((x) => x.marks.filter((m) => m.sentinelId === id).map((m) => new Date(m.at).getHours()));
    expect(of('mine')).toEqual([15, 18, 21, 0]);
    expect(of('off')).toEqual([]);
    expect(of('there')).toEqual([15]);
    expect(s.slots.every((x) => x.x > s.now)).toBe(true);
  });

  it('a full half hour keeps the failure and says how many more there are', () => {
    const start = NOW - 2 * HOUR;
    const s = stripOf(at([sentinel('a')], [...Array.from({ length: 9 }, (_, i) => run(`r${i}`, 'a', start + i * 1000)), run('bad', 'a', start + 20_000, 'failed')]), NOW);
    expect(s.slots).toHaveLength(1);
    expect(s.slots[0]!.marks).toHaveLength(MARKS_SHOWN - 1);
    expect(s.slots[0]!.marks.some((m) => m.runId === 'bad')).toBe(true);
    expect(s.slots[0]!.more).toBe(10 - (MARKS_SHOWN - 1));
  });
});
