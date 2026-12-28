import { describe, expect, it } from 'vitest';
import { dueNow, nextRunAt } from '../src/core/sentinel/clock.js';
import type { ScheduleTrigger } from '../src/core/sentinel/model.js';

/** When schedules run (docs/sentinel.md §4, "Clock"), in a named zone so the tests read the same anywhere. */

const NY = 'America/New_York';
const BERLIN = 'Europe/Berlin';
const t = (iso: string): number => new Date(iso).getTime();
const iso = (ms: number | undefined): string | undefined => (ms === undefined ? undefined : new Date(ms).toISOString());
const every = (patch: Partial<ScheduleTrigger>): ScheduleTrigger => ({ kind: 'schedule', every: 'day', at: '07:00', missed: 'catch-up', ...patch });

describe('nextRunAt', () => {
  it('every day: today if it’s still ahead, else tomorrow', () => {
    const daily = every({});
    expect(iso(nextRunAt(daily, undefined, t('2026-10-26T06:59:00-04:00'), NY))).toBe('2026-10-26T11:00:00.000Z');
    expect(iso(nextRunAt(daily, undefined, t('2026-10-26T07:00:00-04:00'), NY))).toBe('2026-10-27T11:00:00.000Z');
  });
});

describe('daylight saving', () => {
  it('a time the clocks skip runs just after the gap, once', () => {
    const daily = every({ at: '02:30' });
    // New York springs forward at 2:00 on 8 March 2026: 2:30 doesn't happen, it runs at 3:30 EDT.
    const first = nextRunAt(daily, undefined, t('2026-03-08T00:00:00-05:00'), NY)!;
    expect(iso(first)).toBe('2026-03-08T07:30:00.000Z');
    expect(iso(nextRunAt(daily, first, first, NY))).toBe('2026-03-09T06:30:00.000Z');
  });

  it('a time that happens twice runs the first time only', () => {
    const daily = every({ at: '01:30' });
    // New York falls back at 2:00 on 1 November 2026: 1:30 EDT, then 1:30 EST.
    const first = nextRunAt(daily, undefined, t('2026-11-01T00:00:00-04:00'), NY)!;
    expect(iso(first)).toBe('2026-11-01T05:30:00.000Z');
    expect(iso(nextRunAt(daily, first, first, NY))).toBe('2026-11-02T06:30:00.000Z');
    // Berlin falls back on 25 October 2026: 2:30 CEST is the one.
    const berlin = nextRunAt(every({ at: '02:30' }), undefined, t('2026-10-25T00:00:00+02:00'), BERLIN)!;
    expect(iso(berlin)).toBe('2026-10-25T00:30:00.000Z');
    expect(iso(nextRunAt(every({ at: '02:30' }), berlin, berlin, BERLIN))).toBe('2026-10-26T01:30:00.000Z');
  });
});

describe('missed slots', () => {
  const daily = every({});
  const lastRan = t('2026-10-23T07:00:00-04:00');
  const now = t('2026-10-26T10:00:00-04:00');

  it('catch-up: runs once for every slot missed, never once per slot', () => {
    const due = dueNow(daily, lastRan, now, { tz: NY });
    expect(due).toEqual({ kind: 'run', slot: t('2026-10-26T07:00:00-04:00'), late: true, missed: 3 });
    // Recorded as run: nothing more is due until tomorrow.
    if (due.kind !== 'run') throw new Error('expected a run');
    expect(dueNow(daily, due.slot, now, { tz: NY })).toEqual({ kind: 'wait', at: t('2026-10-27T07:00:00-04:00') });
  });

  it('skip: a missed slot doesn’t run, and the next comes after it', () => {
    const skipping = every({ missed: 'skip' });
    expect(dueNow(skipping, lastRan, now, { tz: NY })).toEqual({ kind: 'skip', slot: t('2026-10-26T07:00:00-04:00'), missed: 3 });
  });
});
