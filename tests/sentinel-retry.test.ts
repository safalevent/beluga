import { describe, expect, it } from 'vitest';
import { failedOnNetwork } from '../src/core/sentinel/retry.js';
import type { ShellResult } from '../src/core/sentinel/runner.js';
import { brief, setup, until } from './sentinel-fakes.js';

/** Runs the network wasn't ready for (docs/sentinel.md §4, "Clock"): the wait after a wake, and tries again. */

const DNS = 'psql: error: could not translate host name "aws-0-us-east-1.pooler.supabase.com" to address';
const said = (output: string, exitCode = 2): ShellResult => ({ exitCode, output, truncated: false, timedOut: false, ms: 5 });
const script = { kind: 'script' as const, command: 'psql -c "select 1"', cwd: 'home' as const, timeoutSec: 5 };
const MIN = 60_000;

describe('failedOnNetwork', () => {
  const failed = (why: string) => ({ state: 'failed' as const, why, headline: why, steps: [] });
  it('knows a source or service it couldn’t reach', () => {
    for (const why of [
      'Star count: the source didn’t answer: Took longer than 30s',
      'Star count: the source didn’t answer: error connecting to api.github.com',
      `the source didn’t answer: ${DNS}`,
      'exit 1: An error occurred with our connection to Stripe. Request was retried 2 times.',
      'getaddrinfo ENOTFOUND api.github.com',
      'fetch failed',
    ])
      expect(failedOnNetwork(failed(why)), why).toBe(true);
  });
  it('leaves a time limit, a script’s own error or a missing row alone', () => {
    for (const why of ['Clean unused images and build cache: took longer than 900 s', 'Timed out after 10 min', 'exit 2: boom', 'found none of yesterday-translations in the source’s rows'])
      expect(failedOnNetwork(failed(why)), why).toBe(false);
    expect(failedOnNetwork({ state: 'done', headline: 'fetch failed', steps: [] })).toBe(false);
  });
});

describe('a scheduled run that failed on the network', () => {
  it('tries again after a minute, without a notice or a failure counted, and the next try works', async () => {
    let now = new Date(2026, 11, 6, 9, 0).getTime();
    let calls = 0;
    const s = setup({ now: () => now, shell: async () => (++calls === 1 ? said(DNS) : said('1', 0)) });
    const made = s.sentinels.create({ name: 'Translations', trigger: brief.trigger, steps: [script] });
    s.sentinels.pause(made.id, false);
    const first = s.sentinels.start(made.id, 'schedule');
    await until(() => s.sentinels.runGet(first.id).run.state === 'failed');
    expect(s.sentinels.runGet(first.id).run.headline).toMatch(/ · trying again in 1 min$/);
    expect(s.sentinels.need(made.id).failures).toBe(0);
    expect(s.notices).toEqual([]);
    // Not before its minute.
    now += 30_000;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(1);
    now += 31_000;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(2);
    const second = s.sentinels.runsOf(made.id)[0]!;
    expect(second).toMatchObject({ by: 'schedule', trigger: { summary: 'Every day at 7:00 (try 2: the last one couldn’t reach the network)' } });
    await until(() => s.sentinels.runGet(second.id).run.state === 'done');
    expect(s.sentinels.need(made.id).failures).toBe(0);
    // Nothing more waits.
    now += 10 * MIN;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(2);
  });

  it('counts one failure, and tells you, once its tries are used up', async () => {
    let now = new Date(2026, 11, 6, 9, 0).getTime();
    const s = setup({ now: () => now, shell: async () => said(DNS) });
    const made = s.sentinels.create({ name: 'Translations', trigger: brief.trigger, steps: [script] });
    s.sentinels.pause(made.id, false);
    const first = s.sentinels.start(made.id, 'schedule');
    await until(() => s.sentinels.runGet(first.id).run.state === 'failed');
    for (const wait of [1, 5]) {
      now += wait * MIN + 1000;
      s.sentinels.tick();
      await until(() => s.sentinels.runsOf(made.id)[0]!.state === 'failed' && s.sentinels.runsOf(made.id).length > 1);
    }
    const runs = s.sentinels.runsOf(made.id);
    expect(runs).toHaveLength(3);
    expect(runs[0]!.headline).not.toMatch(/trying again/);
    expect(runs[1]!.headline).toMatch(/trying again in 5 min$/);
    await until(() => s.sentinels.need(made.id).failures === 1);
    expect(s.notices.filter((n) => n.title === 'Translations failed')).toHaveLength(1);
    now += 60 * MIN;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(3);
  });

  it('a failure that isn’t the network’s, or a run by hand, isn’t tried again', async () => {
    let now = new Date(2026, 11, 6, 9, 0).getTime();
    let output = 'boom';
    const s = setup({ now: () => now, shell: async () => said(output) });
    const made = s.sentinels.create({ name: 'Nightly', trigger: brief.trigger, steps: [script] });
    s.sentinels.pause(made.id, false);
    const scheduled = s.sentinels.start(made.id, 'schedule');
    await until(() => s.sentinels.need(made.id).failures === 1);
    expect(s.sentinels.runGet(scheduled.id).run.headline).not.toMatch(/trying again/);
    output = DNS;
    const yours = s.sentinels.start(made.id, 'you');
    await until(() => s.sentinels.need(made.id).failures === 2);
    expect(s.sentinels.runGet(yours.id).run.headline).not.toMatch(/trying again/);
    now += 10 * MIN;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(2);
  });
});

describe('the wait after a wake', () => {
  it('holds what’s due for a minute after the Mac wakes, and the wait doesn’t make it missed', async () => {
    let now = new Date(2026, 11, 6, 6, 0).getTime();
    const s = setup({ now: () => now, wakeSettleMs: MIN, reply: () => 'Brief' });
    const made = s.sentinels.create({ ...brief, trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'skip' } });
    s.sentinels.pause(made.id, false);
    s.sentinels.tick();
    // Asleep until 7:04: four minutes late, under the five that make a slot missed.
    now = new Date(2026, 11, 6, 7, 4).getTime();
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(0);
    now += 30_000;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(0);
    // 7:05:10: past five minutes now, but it was seen at 7:04, so it runs.
    now = new Date(2026, 11, 6, 7, 5, 10).getTime();
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id).map((r) => r.state)).toEqual(['running']);
    await until(() => s.sentinels.runsOf(made.id)[0]!.state === 'done');
  });

  it('a slot missed for real is still skipped at once', () => {
    let now = new Date(2026, 11, 6, 6, 0).getTime();
    const s = setup({ now: () => now, wakeSettleMs: MIN });
    const made = s.sentinels.create({ ...brief, trigger: { kind: 'schedule', every: 'day', at: '07:00', missed: 'skip' } });
    s.sentinels.pause(made.id, false);
    s.sentinels.tick();
    now = new Date(2026, 11, 6, 9, 0).getTime();
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id).map((r) => r.headline)).toEqual(['Skipped: the Mac was asleep or Beluga was closed']);
  });
});
