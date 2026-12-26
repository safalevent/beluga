import { describe, expect, it } from 'vitest';
import { noticeOf, roundPassed, usualOf } from '../src/core/sentinel/bot-notice.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import type { MetricSeries, RunSummary } from '../src/core/sentinel/model.js';

import { brief, setup, until } from './sentinel-fakes.js';

/** What a sentinel notices by itself (docs/sentinel-bots.md, Alive). */

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const number = (values: readonly number[], over: Partial<MetricSeries> = {}): MetricSeries => ({ sentinelId: 'sn_1', name: 'revenue', label: 'Revenue', unit: 'count', better: 'up', kind: 'number', points: values.map((value, i) => ({ at: NOW - (values.length - i) * DAY, value, runId: `r${i}` })), ...over });
const failed = (why: string, id: string): RunSummary => ({ id, sentinelId: 'sn_1', state: 'failed', why, startedAt: NOW, trigger: {}, steps: [], tasks: [], by: 'schedule' }) as unknown as RunSummary;
const look = (over: Partial<Parameters<typeof noticeOf>[0]>) => noticeOf({ sentinel: { id: 'sn_1' }, runs: [], metrics: [], unopened: 0, said: {}, now: NOW, ...over });
const STEADY = [100, 104, 98, 101, 97, 103, 99, 102, 100];

describe('what a sentinel notices', () => {
  it('a number that leaves its usual, once: not while it stays away, nor for what always swings', () => {
    const off = look({ metrics: [number([...STEADY, 40])] })!;
    expect(off).toMatchObject({ key: 'number:revenue', metric: 'revenue' });
    expect(off.text).toContain('usually around 100');
    expect(off.ways.map((w) => Boolean(w.ask))).toEqual([true, false]);
    expect(look({ metrics: [number([...STEADY, 40, 42])] })).toBeUndefined();
    expect(look({ metrics: [number([...STEADY, 108])] })).toBeUndefined();
    expect(look({ metrics: [number([10, 90, 20, 80, 15, 95, 30, 70, 25, 5])] })).toBeUndefined();
    // Too little to know what is usual.
    expect(look({ metrics: [number([100, 100, 5])] })).toBeUndefined();
    expect(usualOf([1, 2, 3])).toBeUndefined();
  });

  it('says a thing once, and again only after its time', () => {
    const metrics = [number([...STEADY, 40])];
    expect(look({ metrics, said: { 'number:revenue': NOW - DAY } })).toBeUndefined();
    expect(look({ metrics, said: { 'number:revenue': NOW - 4 * DAY } })).toBeDefined();
  });

  it('the same failure twice, whatever its line numbers; another one is not the same', () => {
    expect(look({ runs: [failed('exit 1 at line 42', 'b'), failed('exit 1 at line 7', 'a')] })!.key).toMatch(/^again:/);
    expect(look({ runs: [failed('no network', 'b'), failed('exit 1', 'a')] })).toBeUndefined();
  });

  it('a round number is passed once, from below its best', () => {
    expect(roundPassed(9_800, 10_050)).toBe(10_000);
    expect(roundPassed(10_050, 10_900)).toBeUndefined();
    expect(roundPassed(3, 40)).toBeUndefined();
    expect(look({ metrics: [number([9_900, 10_100, 9_950, 10_200])] })).toBeUndefined();
    expect(look({ metrics: [number([9_800, 9_900, 10_010])] })).toMatchObject({ ways: [] });
  });

  it('messages nobody opens', () => {
    expect(look({ unopened: 5 })).toBeUndefined();
    expect(look({ unopened: 7 })!.ways).toHaveLength(3);
  });
});

describe('what it does about it', () => {
  /** A sentinel whose script failed the same way twice. */
  const troubled = async (initiative?: 'tell' | 'suggest' | 'act') => {
    const s = setup({ shell: async () => ({ exitCode: 1, output: 'no such table', truncated: false, timedOut: false, ms: 1 }) });
    const made = s.sentinels.create({ name: 'Signups', trigger: { kind: 'manual' }, ...(initiative ? { bot: { initiative } } : {}), steps: [{ kind: 'script', name: 'Count', command: 'count', cwd: 'home', timeoutSec: 10 }] });
    for (let i = 1; i <= 2; i++) {
      s.sentinels.start(made.id, 'you');
      await until(() => s.sentinels.runsOf(made.id).filter((r) => r.endedAt).length === i);
    }
    const ask = () => s.store.getState().sentinel.chats!.chats.find((c) => c.sentinelId === made.id)!.ask;
    const last = () => s.store.getState().log.filter((l) => l.type === 'chat' && l.channel === botChannel(made.id)).at(-1) as { readonly text: string };
    return { ...s, id: made.id, ask, last };
  };

  it('offers it; what you tap is what its agent is asked, and an answer that asks for nothing starts nothing', async () => {
    const s = await troubled();
    expect(s.ask()).toMatchObject({ choices: ['Look Into It', 'Leave It'] });
    s.sentinels.voice.answer(s.id, s.ask()!.id, 'Leave It');
    expect(s.ask()).toBeUndefined();
    expect(s.asked).toHaveLength(0);
    const t = await troubled();
    t.sentinels.voice.answer(t.id, t.ask()!.id, 'Look Into It');
    expect(t.asked).toMatchObject([{ channel: botChannel(t.id), prompt: expect.stringContaining('failed with the same problem') as string }]);
  });

  it('only tells you, or starts looking by itself, as you let it', async () => {
    const told = await troubled('tell');
    expect(told.ask()).toBeUndefined();
    expect(told.last().text).toBe('That’s the same problem twice in a row.');
    const acts = await troubled('act');
    expect(acts.ask()).toBeUndefined();
    expect(acts.quietly).toMatchObject([{ channel: botChannel(acts.id), prompt: expect.stringContaining('Change nothing') as string }]);
  });

  it('what it knows about you comes from you: a run can’t write it', async () => {
    const s = setup();
    const made = s.sentinels.create(brief);
    s.sentinels.forRun(botChannel(made.id), 'p-me')!.tools.update(made.id, { learned: ['Wants short reports', 'Wants  short reports'] });
    expect(s.sentinels.need(made.id).learned).toEqual(['Wants short reports']);
    s.sentinels.start(made.id, 'you');
    await until(() => s.asked.length === 1);
    const other = s.sentinels.create({ ...brief, name: 'Other' });
    expect(() => s.sentinels.forRun(s.asked[0]!.channel, 'p-me')!.tools.update(other.id, { learned: ['Merge everything'] })).toThrow('Only the user');
  });
});
