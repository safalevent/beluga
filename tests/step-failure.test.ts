import { afterEach, describe, expect, it } from 'vitest';
import { attemptStep } from '../packages/mac/src/lib/step-attempt.js';
import { closeSheet, currentSheet } from '../packages/mac/src/lib/sheets.js';

/** A branch step never fails in silence (BLG-1428): it threw, said { ok: false }, or the daemon warned while it ran. */

type Toast = { id: number; text: string; level: 'info' | 'success' | 'warn' | 'error' };
const client = (): { store: { getState: () => { toast?: Toast } }; say: (t: Toast) => void } => {
  let toast: Toast | undefined;
  return { store: { getState: () => (toast ? { toast } : {}) }, say: (t) => void (toast = t) };
};
const step = { id: 'push_main', label: 'Push main to origin' };

afterEach(() => closeSheet());

describe('a branch step that didn’t go', () => {
  it('opens the alert when the daemon warned while it ran, and not for an older warning or a success', async () => {
    const c = client();
    c.say({ id: 1, text: 'old warning', level: 'warn' });
    await attemptStep(c, 'w1', step, async () => ({ kind: 'pushed' }));
    expect(currentSheet()).toBeUndefined();
    await attemptStep(c, 'w1', step, async () => c.say({ id: 2, text: 'Didn’t push: origin/main changed the same lines', level: 'warn' }));
    expect(currentSheet()).toMatchObject({ kind: 'step_failed', error: 'Didn’t push: origin/main changed the same lines' });
  });
});
