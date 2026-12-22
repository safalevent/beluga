import { describe, expect, it } from 'vitest';
import { type MetricSeries } from '../src/core/sentinel/model.js';
import { numberWords } from '../packages/mac/src/sentinel/numbers-model.js';

/** Numbers on the Mac (docs/sentinel.md §10): a number tile's words, charts and tables as the chat's views, Add a Tile's list, the sidebar's line. */

const DAY = 86_400_000;
const T = new Date(2026, 9, 27, 8).getTime();

const revenue: MetricSeries = {
  sentinelId: 'sn_s',
  name: 'revenue',
  label: 'Revenue',
  unit: 'currency:USD',
  better: 'up',
  kind: 'number',
  points: [
    { at: T - 7 * DAY, value: 2810, runId: 'r0' },
    { at: T - DAY, value: 3180, runId: 'r6' },
    { at: T, value: 3412, runId: 'r7' },
  ],
};
const failed: MetricSeries = { ...revenue, name: 'failed', label: 'Failed payments', unit: 'count', better: 'down', points: [{ at: T - DAY, value: 3, runId: 'r6' }, { at: T, value: 1, runId: 'r7' }] };
const speed: MetricSeries = { ...revenue, sentinelId: 'sn_p', name: 'home', label: 'Home page', unit: 'ms', better: 'down', points: [{ at: T, value: 372, runId: 'p1' }] };

describe('numbers on the Mac', () => {
  it('a number tile: value, change, its tone by which way is good, what it is compared with, the sparkline', () => {
    expect(numberWords(revenue, 'previous')).toEqual({ label: 'Revenue', value: '$3,412', change: '+$232 (+7.3%)', tone: 'good', vs: 'vs the run before', trend: [2810, 3180, 3412], runId: 'r7', at: T });
    expect(numberWords(revenue, 'week')).toMatchObject({ change: '+$602 (+21.4%)', vs: 'vs last week' });
    expect(numberWords(failed, 'previous')).toMatchObject({ value: '1', change: '−2 (−66.7%)', tone: 'good' });
    // Nothing a month back: it says so; the first number says that.
    expect(numberWords(failed, 'month')).toMatchObject({ tone: 'none', vs: 'nothing from last month' });
    expect(numberWords(speed, 'previous')).toMatchObject({ value: '372 ms', vs: 'its first number' });
    expect(numberWords(speed, 'previous').unit).toBeUndefined();
  });
});
