import { describe, expect, it } from 'vitest';
import { noticeOf, usualOf } from '../src/core/sentinel/bot-notice.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import type { MetricSeries } from '../src/core/sentinel/model.js';

import { brief, setup, until } from './sentinel-fakes.js';

/** What a sentinel notices by itself (docs/sentinel-bots.md, Alive). */

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const number = (values: readonly number[], over: Partial<MetricSeries> = {}): MetricSeries => ({ sentinelId: 'sn_1', name: 'revenue', label: 'Revenue', unit: 'count', better: 'up', kind: 'number', points: values.map((value, i) => ({ at: NOW - (values.length - i) * DAY, value, runId: `r${i}` })), ...over });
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
