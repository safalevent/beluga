import { describe, expect, it } from 'vitest';
import { DEFAULT_PARALLEL } from '../src/core/plans/model.js';
import { PLAN_DEFAULTS, type PlanDefaults, planDefaultsOf, planStartWith } from '../src/shared/plan-defaults.js';
import { Settings } from '../src/shared/settings-schema.js';

const MINE: PlanDefaults = { autonomy: 'autopilot', fullAuto: true, maxParallel: 12, testsAt: 'end' };

describe('how you plan (BLG-1366)', () => {
  it('reads what is saved, and lets one bad part fall back alone', () => {
    expect(planDefaultsOf(undefined)).toEqual(PLAN_DEFAULTS);
    expect(planDefaultsOf({ maxParallel: 6 })).toEqual({ ...PLAN_DEFAULTS, maxParallel: 6 });
    expect(Settings.parse({}).planDefaults).toBeUndefined();
    expect(Settings.parse({ planDefaults: { ...MINE, maxParallel: 999, autonomy: 'wild' } }).planDefaults).toEqual({ ...MINE, maxParallel: DEFAULT_PARALLEL, autonomy: 'gated' });
  });

  it('a new plan takes what it was given, else your defaults; Never wait for me only on Autopilot', () => {
    expect(planStartWith({}, MINE)).toEqual(MINE);
    expect(planStartWith({ autonomy: 'step' }, MINE)).toMatchObject({ autonomy: 'step', fullAuto: false, maxParallel: 12, testsAt: 'end' });
    // Autopilot, as your defaults: Never wait for me comes with it, unless it was said.
    expect(planStartWith({ autonomy: 'autopilot' }, MINE).fullAuto).toBe(true);
    expect(planStartWith({ autonomy: 'autopilot', fullAuto: false }, MINE).fullAuto).toBe(false);
    expect(planStartWith({ autonomy: 'autopilot' }, { ...MINE, autonomy: 'gated' }).fullAuto).toBe(false);
    expect(planStartWith({ fullAuto: true }, undefined)).toMatchObject({ autonomy: 'autopilot', fullAuto: true });
    expect(planStartWith({ maxParallel: 2, testsAt: 'milestone' }, MINE)).toMatchObject({ maxParallel: 2, testsAt: 'milestone' });
  });
});

