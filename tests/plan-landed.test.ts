import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/board/model.js';
import type { PlanBody } from '../src/core/plans/model.js';
import { isLivePlan } from '../src/core/plans/owner.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { fakeGit, setup } from './plan-repos-kit.js';

/** A done plan never stays in the sidebar for good: its branch merged into main by hand, gone, or its chat deleted (BLG-1383). */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' } as Actor;
const BODY = { title: 'Devices', goal: '', milestones: [{ id: 'm', title: 'M', criteria: [], tasks: [{ id: 't', title: 'T', acceptance: [], blockedBy: [], project: 'api' }] }] } as unknown as PlanBody;

function donePlan(landed: Map<string, 'main' | 'gone'>, opts: { done?: boolean } = {}) {
  const { git } = fakeGit();
  const asked: string[] = [];
  const withLanded: PlanGit = { ...git, landed: async (p, b) => (asked.push(`${p}:${b}`), landed.get(p)) };
  const t = setup({ git: withLanded });
  const plan = t.plans.create({ projectId: 'api', home: 'ws:c1' }, me);
  t.plans.approved(plan.id, BODY, me, '1 task');
  t.plans.setBranch(plan.id, 'plan/devices', true);
  if (opts.done !== false) t.plans.pass(plan.id, 'm', me);
  return { ...t, id: plan.id, asked, live: () => isLivePlan(t.plans.need(plan.id)) };
}

describe('a done plan whose branch reached main outside Beluga', () => {
  it('stays while its branch is not in main, and ships once git finds it there', async () => {
    const landed = new Map<string, 'main' | 'gone'>();
    const t = donePlan(landed);
    await t.work.pilot.pollPrs();
    expect(t.asked).toEqual(['api:plan/devices']);
    expect(t.live()).toBe(true);
    landed.set('api', 'main');
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.id).shipped).toMatchObject({ how: 'local' });
    expect(t.live()).toBe(false);
  });

  it('closes when its branch is gone from here and from origin', async () => {
    const t = donePlan(new Map([['api', 'gone']]));
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.id).shipped).toBeUndefined();
    expect(t.plans.need(t.id).closedAt).toBeDefined();
    expect(t.live()).toBe(false);
  });

  it('leaves a running plan alone', async () => {
    const t = donePlan(new Map([['api', 'main']]), { done: false });
    await t.work.pilot.pollPrs();
    expect(t.asked).toEqual([]);
    expect(t.plans.need(t.id).shipped).toBeUndefined();
  });
});

describe('a plan whose chat is deleted', () => {
  it('closes when it is done; a running one stays', () => {
    const done = donePlan(new Map());
    done.worktreeEvent({ kind: 'removed', id: 'c1' });
    expect(done.plans.need(done.id).closedAt).toBeDefined();
    expect(done.live()).toBe(false);

    const running = donePlan(new Map(), { done: false });
    running.worktreeEvent({ kind: 'removed', id: 'c1' });
    expect(running.plans.need(running.id).closedAt).toBeUndefined();
  });

  it('archiving the chat keeps the plan', () => {
    const t = donePlan(new Map());
    t.worktreeEvent({ kind: 'archived', id: 'c1' });
    expect(t.plans.need(t.id).closedAt).toBeUndefined();
  });
});
