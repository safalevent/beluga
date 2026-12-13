import { describe, expect, it } from 'vitest';
import { needsYou } from '../src/companion/needs-you.js';
import { Store, initialState } from '../src/core/store.js';

/** BLG-1178: your agent's Chrome card on the phone offers Always for its project, like on the Mac. */

const labels = (approval: Record<string, unknown>): string[] => {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Your agent wants to use your Chrome: read a page', detail: '', ...approval } as never });
  return needsYou(store.getState()).find((n) => n.id === 'approval:a1')!.actions.map((a) => a.label);
};

describe('the Chrome card on the phone', () => {
  it('offers Always for the project the run works in', () => {
    expect(labels({ once: true, project: 'shop' })).toEqual(['Allow once', 'Decline', 'Always allow for shop']);
  });

  it('offers no Always outside a project', () => {
    expect(labels({ once: true })).toEqual(['Allow once', 'Decline']);
  });
});
