import { describe, expect, it } from 'vitest';
import { alwaysChoices } from '../src/core/approval-choices.js';
import { needsYou } from '../src/companion/needs-you.js';
import { type Approval, Store, initialState } from '../src/core/store.js';

/**
 * B2-137: every place that answers an approval offers the same Always, drawn from the approval
 * itself, with the labels it had before.
 */

const approval = (extra: Partial<Approval>): Approval => ({ id: 'a1', kind: 'tool', title: 'b137 wants to use archive_worktree', detail: '', ...extra });
const phoneAlways = (a: Approval): unknown[][] => {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'approval_add', approval: a });
  return needsYou(store.getState())
    .find((n) => n.id === `approval:${a.id}`)!
    .actions.filter((x) => x.tone === 'plain')
    .map((x) => [x.label, x.args[0]]);
};

describe('an approval’s Always', () => {
  it('is not offered on a once card, a secret asked once, or a chain (only your agent’s Chrome in a project keeps its Always)', () => {
    expect(alwaysChoices(approval({ once: true, project: 'shop' }))).toEqual([{ answer: 'project', label: 'Always for shop' }]);
    expect(alwaysChoices(approval({ kind: 'request', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ once: true }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'secret', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'chain', once: true }))).toEqual([]);
  });

  it('the phone offers the same Always, and none on a once card', () => {
    expect(phoneAlways(approval({}))).toEqual([['Always', 'always']]);
    expect(phoneAlways(approval({ once: true, project: 'shop' }))).toEqual([['Always for shop', 'project']]);
    expect(phoneAlways(approval({ once: true }))).toEqual([]);
  });
});
