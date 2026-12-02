import { describe, expect, it } from 'vitest';
import { needsYou } from '../src/companion/views.js';
import { Store, initialState } from '../src/core/store.js';

/** B2-13: an external agent's merge or archive card reaches the phone with Always when the rule offers it. */
describe('the phone’s card for an external merge or archive', () => {
  const actionsOf = (once: boolean) => {
    const store = new Store(initialState('room'));
    // As src/external/launch.ts poses it: a tool card, with `once` only when there is no Always.
    store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'GrokBot wants to use merge_worktree (Always: for api, until Beluga quits)', detail: 'Worktree one.', askedAt: 1, ...(once ? { once: true } : {}) } });
    return needsYou(store.getState()).find((n) => n.id === 'approval:a1')!.actions.map((a) => [a.label, a.args]);
  };

  it('at local full it offers Always, for this project', () => {
    expect(actionsOf(false)).toEqual([['Approve', ['yes', 'a1']], ['Decline', ['no', 'a1']], ['Always', ['always', 'a1']]]);
  });

  it('below full it asks each time: no Always', () => {
    expect(actionsOf(true)).toEqual([['Allow once', ['yes', 'a1']], ['Decline', ['no', 'a1']]]);
  });
});
