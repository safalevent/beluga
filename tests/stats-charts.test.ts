import { describe, expect, it } from 'vitest';
import { emptyStats } from '../src/core/stats/file.js';
import { observePlan } from '../src/core/stats/tally.js';
import { planSummary } from '../src/shared/stats.js';

/** Plan sessions kept as they go, and the trend the Usage tab draws (BLG-755). */

const NOW = new Date(2026, 10, 7, 15).getTime();
const H = 3_600_000;

describe('plan windows', () => {
  it('keeps the highest each session reached, closes it when it resets, and drops one never used', () => {
    let file = observePlan(emptyStats(NOW), [{ runtime: 'claude', kind: 'session', pct: 20, resetsAt: NOW + 2 * H }], NOW);
    file = observePlan(file, [{ runtime: 'claude', kind: 'session', pct: 64, resetsAt: NOW + 2 * H + 60_000 }], NOW + H);
    // A reading lower than the peak (the provider rounds) doesn't lower it.
    file = observePlan(file, [{ runtime: 'claude', kind: 'session', pct: 60, resetsAt: NOW + 2 * H }], NOW + H);
    expect(file.plan).toEqual([{ runtime: 'claude', kind: 'session', resetsAt: NOW + 2 * H, peak: 64, open: true }]);
    // The next session: the first one is over.
    file = observePlan(file, [{ runtime: 'claude', kind: 'session', pct: 0, resetsAt: NOW + 8 * H }], NOW + 3 * H);
    expect(file.plan.map((w) => [w.peak, w.open ?? false])).toEqual([
      [64, false],
      [0, true],
    ]);
    // Past its reset with nothing new read: closed, and (never used) not kept.
    file = observePlan(file, [], NOW + 9 * H);
    expect(file.plan).toHaveLength(1);
    // Nothing changed: the same file back (nothing to write).
    expect(observePlan(file, [], NOW + 9 * H)).toBe(file);
  });

  it('sums up the sessions: used on average, ran out, and the time left unused', () => {
    const plan = [
      { runtime: 'claude', kind: 'session' as const, resetsAt: NOW - 10 * H, peak: 100 },
      { runtime: 'claude', kind: 'session' as const, resetsAt: NOW - 2 * H, peak: 50 },
      { runtime: 'claude', kind: 'session' as const, resetsAt: NOW + 3 * H, peak: 10, open: true as const },
      { runtime: 'codex', kind: 'session' as const, resetsAt: NOW - 2 * H, peak: 5 },
    ];
    expect(planSummary(plan, 'claude', 'session', NOW - 24 * H)).toEqual({ windows: 2, used: 75, maxed: 1, leftMs: 2.5 * H });
  });
});
