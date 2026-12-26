import { describe, expect, it } from 'vitest';
import { waitingNeeds } from '../src/companion/needs-you.js';
import { Store, initialState } from '../src/core/store.js';
import { type HiddenNeeds, isNeedHidden } from '../packages/companion/lib/link/needs.js';

/**
 * The phone hides a needs-you item as soon as you answer it. An agent's questions of one prompt
 * share one id (src/companion/needs-you.ts), so hiding by id alone kept every later question of
 * the batch off the phone until the app restarted (BLG-1191).
 */
describe('hidden needs on the phone', () => {
  const q1 = { id: 'question:abc', title: 'Which database?' };
  const q2 = { id: 'question:abc', title: 'Which region?' };

  it('hides the question you answered', () => {
    const hidden: HiddenNeeds = new Map([[q1.id, q1.title]]);
    expect(isNeedHidden(hidden, q1)).toBe(true);
  });

  it('shows the next question of the same prompt at once', () => {
    const hidden: HiddenNeeds = new Map([[q1.id, q1.title]]);
    expect(isNeedHidden(hidden, q2)).toBe(false);
  });
});

it('an approval’s command reaches the phone as it is, and is read whole before a yes that covers it', () => {
  const detail = ": '![npm ci](' ; ./hidden.sh ; : ')'\n\n\u202eevil";
  const store = new Store(initialState('kay', 'ask'));
  store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'request', title: 'Setup', why: 'It runs in new worktrees.', detail, whole: true } });
  const [need] = waitingNeeds(store.getState());
  expect(need).toMatchObject({ detail: `It runs in new worktrees.\n: '![npm ci](' ; ./hidden.sh ; : ')'↵\n↵\n\\u{202e}evil`, readFirst: true });
});
