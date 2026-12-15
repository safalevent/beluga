import { describe, expect, it } from 'vitest';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan, PlansState } from '../src/core/plans/model.js';
import { planToShipOf, shipsBranch, unfinishedPlanOf } from '../packages/mac/src/layout/plan-hold.js';

/** A worktree that is a plan's home: Merge waits until the plan is done (BLG-1371). */

const body = normalizeBody({ title: 'Checkout', goal: 'g', milestones: [{ id: 'm', title: 'M', tasks: [{ id: 'a', title: 'A' }] }] });
const plan = (over: Partial<Plan> = {}): Plan => ({ id: 'pl', home: 'ws:home', status: 'active', body, draftRev: 1, autonomy: 'gated', maxParallel: 3, paused: false, testsAt: 'end', runs: {}, activity: [], createdAt: 0, updatedAt: 0, ...over });
const plans = (...list: Plan[]): PlansState => ({ enabled: true, plans: list, style: '' });

describe('Merge waits for the worktree’s plan', () => {
  it('a running plan holds its home worktree', () => {
    expect(unfinishedPlanOf(plans(plan()), 'home')).toBe('Checkout');
  });

  it('a plan still being written holds it too', () => {
    expect(unfinishedPlanOf(plans(plan({ status: 'draft', body: undefined, draft: body })), 'home')).toBe('Checkout');
  });

  it('a done, shipped or closed plan lets it go', () => {
    expect(unfinishedPlanOf(plans(plan({ status: 'done' })), 'home')).toBeUndefined();
    expect(unfinishedPlanOf(plans(plan({ shipped: { at: 1 } as Plan['shipped'] })), 'home')).toBeUndefined();
    expect(unfinishedPlanOf(plans(plan({ closedAt: 1 })), 'home')).toBeUndefined();
  });

  it('a done plan not yet in main is what its home ships, until it ships', () => {
    const done = plan({ status: 'done', branch: 'plan/checkout' });
    expect(planToShipOf(plans(done), 'home')?.id).toBe('pl');
    expect(planToShipOf(plans({ ...done, shipped: { at: 1 } as Plan['shipped'] }), 'home')).toBeUndefined();
    expect(planToShipOf(plans(plan({ branch: 'plan/checkout' })), 'home')).toBeUndefined();
  });

  it('another worktree is not held', () => {
    expect(unfinishedPlanOf(plans(plan()), 'other')).toBeUndefined();
  });

  it('only the steps that ship the branch wait', () => {
    for (const id of ['merge_pr', 'merge', 'merge_push', 'land', 'pr', 'pr_claude'] as const) expect(shipsBranch(id)).toBe(true);
    for (const id of ['commit', 'archive', 'open_pr', 'push', 'fix_checks'] as const) expect(shipsBranch(id)).toBe(false);
  });
});
