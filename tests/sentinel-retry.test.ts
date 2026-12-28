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
});
