import { describe, expect, it } from 'vitest';
import type { Plan, PlansState } from '../src/core/plans/model.js';
import { placeOf, placeOfView, readPlaces, withPlace } from '../packages/mac/src/plans/plan-place.js';

const plans = (...list: Array<Pick<Plan, 'id' | 'home'>>): PlansState => ({ enabled: true, style: '', plans: list as unknown as Plan[] });

describe('where a plan was left (its page or its whole conversation)', () => {
  const state = plans({ id: 'p1', home: 'ws:home1' });

  it('reads the plan page as the page, and the plan’s own worktree as its whole conversation', () => {
    expect(placeOfView(state, { kind: 'plan', id: 'p1' })).toEqual({ planId: 'p1', place: 'plan' });
    expect(placeOfView(state, { kind: 'workspace', id: 'home1' })).toEqual({ planId: 'p1', place: 'chat' });
  });

  it('ignores other worktrees and views', () => {
    expect(placeOfView(state, { kind: 'workspace', id: 'other' })).toBeUndefined();
    expect(placeOfView(state, { kind: 'tasks' })).toBeUndefined();
  });

  it('opens on the page by default, and in the conversation once left there, and back', () => {
    expect(placeOf([], 'p1')).toBe('plan');
    const left = withPlace([], 'p1', 'chat');
    expect(placeOf(left, 'p1')).toBe('chat');
    expect(placeOf(withPlace(left, 'p1', 'plan'), 'p1')).toBe('plan');
    expect(withPlace(left, 'p1', 'chat')).toEqual(['p1']);
  });

  it('reads only plan ids from what was saved', () => {
    expect(readPlaces(['p1', 3, null, 'p2'])).toEqual(['p1', 'p2']);
    expect(readPlaces({})).toEqual([]);
  });
});
