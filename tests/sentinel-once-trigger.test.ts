import { describe, expect, it } from 'vitest';
import { dueNow, nextRunAt } from '../src/core/sentinel/clock.js';
import type { OnceTrigger } from '../src/core/sentinel/model.js';
import { setup } from './sentinel-fakes.js';

/** A one-time trigger ('in 5 hours'): it runs once at its moment, then has no next time. */

const AT = '2026-11-12T14:00:00+01:00';
const at = Date.parse(AT);
const once = (missed: OnceTrigger['missed'] = 'catch-up'): OnceTrigger => ({ kind: 'once', at: AT, missed });
const notify = { kind: 'notify' as const, name: 'Tell me', phone: false };

describe('the clock, for a one-time trigger', () => {
  it('runs at its moment before it ran, and never after', () => {
    const turnedOn = at - 5 * 3600_000;
    expect(nextRunAt(once(), turnedOn, turnedOn)).toBe(at);
    expect(dueNow(once(), turnedOn, at - 1000)).toEqual({ kind: 'wait', at });
    expect(dueNow(once(), turnedOn, at + 1000)).toEqual({ kind: 'run', slot: at, late: false, missed: 1 });
    expect(nextRunAt(once(), at, at + 1000)).toBeUndefined();
    expect(dueNow(once(), at, at + 3600_000)).toEqual({ kind: 'wait' });
  });
});

describe('a sentinel with a one-time trigger', () => {
  it('runs once on the tick, then stays with no next time', () => {
    let now = at - 3600_000;
    const s = setup({ now: () => now });
    const made = s.sentinels.create({ name: 'Later', trigger: once(), steps: [notify] });
    s.sentinels.pause(made.id, false);
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(0);
    now = at + 1000;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(1);
    now = at + 3600_000;
    s.sentinels.tick();
    expect(s.sentinels.runsOf(made.id)).toHaveLength(1);
    expect(s.sentinels.get(made.id)).toBeDefined();
    expect(s.sentinels.state().nextAt[made.id]).toBeUndefined();
  });
});
