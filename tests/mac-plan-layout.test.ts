import { describe, expect, it } from 'vitest';
import type { Plan, PlansState } from '../src/core/plans/model.js';
import { Store, initialState } from '../src/core/store.js';
import { CHAT_MIN, DEFAULT_PLAN_LAYOUT, readPlanLayout } from '../packages/mac/src/plans/plan-layout.js';

describe('plan page layout', () => {
  it('reads older and broken saves as the defaults', () => {
    expect(readPlanLayout(undefined)).toEqual(DEFAULT_PLAN_LAYOUT);
    expect(readPlanLayout({ display: 'outline', chat: false })).toEqual({ ...DEFAULT_PLAN_LAYOUT, display: 'outline' });
    expect(readPlanLayout({ closed: ['a', 3, 'b'], chatWidth: 'wide' })).toEqual({ ...DEFAULT_PLAN_LAYOUT, closed: ['a', 'b'] });
    expect(readPlanLayout({ chatWidth: 120 }).chatWidth).toBe(CHAT_MIN);
  });
});

describe('a plan’s own conversation', () => {
  const plans = (...list: Array<Pick<Plan, 'home' | 'status'>>): PlansState => ({ enabled: true, style: '', plans: list as unknown as Plan[] });

  it('is never left in plan mode, even when it had it on before (KLD-66)', () => {
    const store = new Store(initialState('room'));
    // Older state: plan mode switched on in two conversations, before either was a plan's home.
    store.dispatch({ type: 'plan_mode', channel: 'ws:a', on: true });
    store.dispatch({ type: 'plan_mode', channel: 'ws:b', on: true });
    // Plans load (a restart) with ws:a as a live plan's home: its plan mode goes, ws:b keeps it.
    store.dispatch({ type: 'plans_init', state: plans({ home: 'ws:a', status: 'active' }) });
    expect(store.getState().planMode).toEqual({ 'ws:b': true });
    // ws:b becomes a plan's home: off too.
    store.dispatch({ type: 'plan_put', plan: { id: 'p2', home: 'ws:b', status: 'draft' } as unknown as Plan });
    expect(store.getState().planMode).toEqual({});
  });
});
