import { describe, expect, it } from 'vitest';
import type { PlansState } from '../src/core/plans/model.js';
import { panelOf, placeOf, planChatOf, readPlaces, reopenOf, seenAs, withPanel, withPlace } from '../packages/mac/src/plans/plan-place.js';

const plan = (id: string, home: string) => ({ id, home });

describe('how a plan was last seen in the chats (its page or its whole conversation)', () => {
  it('opens on the page by default, in the conversation once seen there, and back', () => {
    expect(placeOf([], 'p1')).toBe('plan');
    const left = withPlace([], 'p1', 'chat');
    expect(placeOf(left, 'p1')).toBe('chat');
    expect(placeOf(withPlace(left, 'p1', 'plan'), 'p1')).toBe('plan');
    expect(withPlace(left, 'p1', 'chat')).toBe(left);
  });

  it('keeps the right panel of the conversation apart from the place', () => {
    expect(panelOf([], 'p1')).toBeUndefined();
    const closed = withPanel(withPlace([], 'p1', 'chat'), 'p1', false);
    expect(panelOf(closed, 'p1')).toBe(false);
    expect(placeOf(closed, 'p1')).toBe('chat');
    // Seeing the page keeps how the conversation's panel was.
    expect(panelOf(withPlace(closed, 'p1', 'plan'), 'p1')).toBe(false);
    expect(withPanel(closed, 'p1', false)).toBe(closed);
  });

  it('reopens the conversation with its panel, or the page', () => {
    const places = withPanel(withPlace([], 'p1', 'chat'), 'p1', false);
    expect(reopenOf(places, plan('p1', 'ws:w1'))).toEqual({ kind: 'chat', ws: 'w1', panel: false });
    expect(reopenOf(withPlace(places, 'p1', 'plan'), plan('p1', 'ws:w1'))).toEqual({ kind: 'plan' });
    expect(reopenOf(withPlace([], 'p2', 'chat'), plan('p2', 'ws:w2'))).toEqual({ kind: 'chat', ws: 'w2' });
    // A conversation that isn't a worktree's has no chat to reopen.
    expect(reopenOf(withPlace([], 'p3', 'chat'), plan('p3', 'assistant'))).toEqual({ kind: 'plan' });
  });

  it('takes the page however it was opened, but not from Work, and the conversation always', () => {
    const plans = { plans: [{ id: 'p1', home: 'ws:w1' }] } as unknown as PlansState;
    const page = { kind: 'plan', id: 'p1' } as const;
    // From its chat's Open Plan, a notification, search: the page.
    expect(seenAs(plans, page, { kind: 'workspace', id: 'w1', tab: 'chat' })).toEqual({ id: 'p1', place: 'plan' });
    expect(seenAs(plans, page, { kind: 'overview' })).toEqual({ id: 'p1', place: 'plan' });
    expect(seenAs(plans, page, undefined)).toEqual({ id: 'p1', place: 'plan' });
    // From Work: says nothing.
    expect(seenAs(plans, page, { kind: 'plans' })).toBeUndefined();
    expect(seenAs(plans, page, { kind: 'tasks' })).toBeUndefined();
    // Its conversation, from anywhere.
    expect(seenAs(plans, { kind: 'workspace', id: 'w1', tab: 'chat' }, { kind: 'plans' })).toEqual({ id: 'p1', place: 'chat' });
    // Another chat, or a plan that isn't there: nothing.
    expect(seenAs(plans, { kind: 'workspace', id: 'w2', tab: 'chat' }, page)).toBeUndefined();
    expect(seenAs(plans, { kind: 'plan', id: 'gone' }, undefined)).toBeUndefined();
  });

  it('knows the plan whose conversation is on screen', () => {
    const plans = { plans: [{ id: 'p1', home: 'ws:w1' }] } as unknown as PlansState;
    expect(planChatOf(plans, { kind: 'workspace', id: 'w1', tab: 'chat' })).toBe('p1');
    expect(planChatOf(plans, { kind: 'workspace', id: 'w2', tab: 'chat' })).toBeUndefined();
    expect(planChatOf(plans, { kind: 'plan', id: 'p1' })).toBeUndefined();
  });

  it('reads what was saved, the old list of plan ids too', () => {
    expect(readPlaces(['p1', 3, null, 'p2'])).toEqual([
      { id: 'p1', place: 'chat' },
      { id: 'p2', place: 'chat' },
    ]);
    expect(readPlaces([{ id: 'p1', place: 'plan', panel: true }, { id: 'p2', place: 'x' }, { place: 'chat' }])).toEqual([{ id: 'p1', place: 'plan', panel: true }]);
    expect(readPlaces({})).toEqual([]);
  });

  it('forgets the oldest past 200', () => {
    let places = withPlace([], 'first', 'chat');
    for (let i = 0; i < 200; i++) places = withPlace(places, `p${i}`, 'chat');
    expect(places).toHaveLength(200);
    expect(placeOf(places, 'first')).toBe('plan');
  });
});
