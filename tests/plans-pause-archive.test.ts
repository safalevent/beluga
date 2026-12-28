import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/core/board/model.js';
import { isListedPlan, isLivePlan } from '../src/core/plans/owner.js';
import { Plans } from '../src/core/plans/plans.js';
import { Store, initialState } from '../src/core/store.js';
import { handSourceOf } from '../src/core/triage/facts.js';

/**
 * The softer ways out of a plan (BLG-75): Pause and Resume, Archive and Restore, and Clear Requests.
 * A paused or archived plan never says it needs you.
 */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' } as Actor;
const BODY = { title: 'x', goal: '', milestones: [{ id: 'm', title: 'M', criteria: [], tasks: [{ id: 't', title: 'T', acceptance: [], blockedBy: [] }] }] } as never;

function setup() {
  let at = 1000;
  const store = new Store(initialState('room'));
  const plans = new Plans({ store, dir: null, now: () => (at += 10) });
  const plan = plans.create({ projectId: 'api', home: 'ws:main' }, me);
  plans.approved(plan.id, BODY, me, '1 task');
  const key = `plan:${plan.id}`;
  // It waits for you twice: a task that stopped again, and a question in its own chat.
  plans.setWatch(plan.id, 't', { at: 1, reason: 'stopped', run: 'r1', needsYou: true, line: 'T stopped again' });
  store.dispatch({ type: 'question_add', question: { qid: 'q1', requestId: 'q1', owner: 'p-me', channel: 'ws:main', question: { kind: 'question', questions: [] }, picked: {} } as never });
  store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Run it', detail: '', channel: 'ws:main' } });
  const hand = () => handSourceOf(store.getState(), key);
  return { store, plans, id: plan.id, key, hand };
}

describe('pausing a plan', () => {
  it('active → paused → active: it leaves Needs input, and Resume brings back what still waits', () => {
    const t = setup();
    expect(t.hand()).toMatchObject({ planStuck: true, openIds: ['a1', 'q1'] });
    expect(t.plans.setPaused(t.id, true, me).paused).toBe(true);
    expect(t.hand()).toMatchObject({ planStuck: false, openIds: [] });
    expect(t.plans.setPaused(t.id, false, me).paused).toBe(false);
    expect(t.hand()).toMatchObject({ planStuck: true, openIds: ['a1', 'q1'] });
  });
});

describe('archiving a plan', () => {
  it('active → archived → restored: off the lists and paused, then back as it was', () => {
    const t = setup();
    const archived = t.plans.archive(t.id, me);
    expect(archived).toMatchObject({ paused: true, archivedBy: me });
    expect(archived.archivedAt).toBeGreaterThan(0);
    expect(isListedPlan(archived)).toBe(false);
    // Its conversations stay folded into it: they don't come back as chats of their own.
    expect(isLivePlan(archived)).toBe(true);
    expect(t.hand()).toMatchObject({ planStuck: false, openIds: [] });
    expect(() => t.plans.archive(t.id, me)).toThrow(/already archived/);

    const restored = t.plans.restore(t.id, me);
    expect(restored.archivedAt).toBeUndefined();
    expect(restored.paused).toBe(false);
    expect(isListedPlan(restored)).toBe(true);
    expect(restored.activity.map((e) => e.kind).slice(-2)).toEqual(['archived', 'restored']);
  });

  it('an archived plan never starts running: its draft can’t be approved, and a reopened milestone keeps it paused', () => {
    const t = setup();
    const draft = t.plans.create({ projectId: 'api', home: 'ws:other' }, me);
    t.plans.archive(draft.id, me);
    expect(() => t.plans.approved(draft.id, BODY, me, '1 task')).toThrow(/archived/);
    t.plans.pass(t.id, 'm', me);
    expect(t.plans.need(t.id).status).toBe('done');
    t.plans.archive(t.id, me);
    expect(t.plans.reopen(t.id, 'm', me)).toMatchObject({ status: 'active', paused: true });
    expect(t.plans.restore(t.id, me).paused).toBe(false);
  });
});
