import { describe, expect, it } from 'vitest';
import { LATE_MS, dueNow, nextRunAt } from '../src/core/sentinel/clock.js';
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

  it('missed while the Mac slept: catch-up runs it when the Mac is back', () => {
    expect(dueNow(once('catch-up'), at - 3600_000, at + LATE_MS + 60_000)).toEqual({ kind: 'run', slot: at, late: true, missed: 1 });
  });

  it('missed while the Mac slept: skip runs nothing', () => {
    expect(dueNow(once('skip'), at - 3600_000, at + LATE_MS + 60_000)).toEqual({ kind: 'skip', slot: at, missed: 1 });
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

describe('a moment in the past', () => {
  it('is refused at create and at update', () => {
    const s = setup({ now: () => at + 1000 });
    expect(() => s.sentinels.create({ name: 'Late', trigger: once(), steps: [notify] })).toThrow(/That moment has passed/);
    const made = s.sentinels.create({ name: 'Manual', steps: [notify] });
    expect(() => s.sentinels.update(made.id, { trigger: once() })).toThrow(/That moment has passed/);
  });
});

describe('turning on and changing a one-time trigger', () => {
  it('turning one on after its moment is refused (it would never run)', () => {
    let now = at - 3600_000;
    const s = setup({ now: () => now });
    const made = s.sentinels.create({ name: 'Later', trigger: once(), steps: [notify] });
    now = at + 1000;
    expect(() => s.sentinels.pause(made.id, false)).toThrow(/That moment has passed/);
    expect(s.sentinels.get(made.id)!.paused).toBe(true);
  });
});
