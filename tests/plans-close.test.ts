import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/board/model.js';
import { planForHome } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { Store, initialState } from '../src/core/store.js';

/** A closed plan keeps its record, and a chat lists all of its plans (BLG-414). */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' } as Actor;

function setup(opts: { dir?: string } = {}) {
  let at = 1000;
  const store = new Store(initialState('room'));
  const plans = new Plans({ store, dir: opts.dir ?? null, now: () => (at += 10) });
  return { store, plans, state: () => store.getState().plans };
}

describe('closing a plan', () => {
  it('is read-only: no draft, no resume', () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, me);
    t.plans.close(plan.id, me);
    expect(() => t.plans.writeDraft(plan.id, { title: 'x', milestones: [] } as never, me)).toThrow(/closed/);
    expect(() => t.plans.setPaused(plan.id, false, me)).toThrow(/closed/);
  });

  it('an active plan, closed: nothing of its course changes', () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, me);
    t.plans.approved(plan.id, { title: 'x', goal: '', milestones: [{ id: 'm', title: 'M', criteria: [], tasks: [{ id: 't', title: 'T', acceptance: [], blockedBy: [] }] }] } as never, me, '1 task');
    t.plans.close(plan.id, me);
    expect(() => t.plans.pass(plan.id, 'm', me)).toThrow(/closed/);
    expect(() => t.plans.setMaxParallel(plan.id, 5, me)).toThrow(/closed/);
    expect(() => t.plans.setAutonomy(plan.id, 'autopilot', me)).toThrow(/closed/);
    expect(() => t.plans.setTestsAt(plan.id, 'end', me)).toThrow(/closed/);
    expect(() => t.plans.checkAsked(plan.id, 'm')).toThrow(/closed/);
    expect(t.plans.need(plan.id)).toMatchObject({ status: 'active', maxParallel: plan.maxParallel });
    expect(t.plans.need(plan.id).runs.m?.passedAt).toBeUndefined();
  });
});

describe('plans.json', () => {
  it('an old file (no closedAt) loads with all it had; a closed plan loads closed', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'plans-close-'));
    const old = { id: 'pl_old', projectId: 'api', home: 'ws:main', status: 'draft', draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: {}, activity: [], createdAt: 1, updatedAt: 1 };
    const closed = { ...old, id: 'pl_closed', home: 'ws:b', closedAt: 5, closedBy: me };
    writeFileSync(path.join(dir, 'plans.json'), JSON.stringify({ version: 1, plans: [old, closed] }));
    const t = setup({ dir });
    expect(t.plans.need('pl_old')).toMatchObject(old);
    expect(t.plans.need('pl_closed')).toMatchObject({ closedAt: 5, closedBy: me });
    expect(planForHome(t.state(), 'ws:main')?.id).toBe('pl_old');
    expect(planForHome(t.state(), 'ws:b')).toBeUndefined();
  });
});
