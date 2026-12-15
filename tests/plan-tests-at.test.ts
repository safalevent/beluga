import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Plans } from '../src/core/plans/plans.js';
import { checkTestsNote } from '../src/core/plans/prompt.js';
import { Store, initialState } from '../src/core/store.js';

/** When a plan runs its test suites: proof sized to the task, the full suites once per milestone or at the end. */

const me = { kind: 'beluga' } as const;

describe('when to run tests', () => {
  it('starts each milestone by default, can be set at creation, changes with a note, and is saved', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-plans-'));
    const plans = new Plans({ store: new Store(initialState('room')), dir, saveDelayMs: 0 });
    expect(plans.create({ projectId: 'p', home: 'ws:a' }, me).testsAt).toBe('milestone');
    const plan = plans.create({ projectId: 'p', home: 'ws:b', testsAt: 'end' }, me);
    expect(plan.testsAt).toBe('end');
    const back = plans.setTestsAt(plan.id, 'milestone', me);
    expect(back.testsAt).toBe('milestone');
    expect(back.activity.at(-1)?.text).toMatch(/once per milestone/);
    expect(plans.setTestsAt(plan.id, 'milestone', me)).toBe(back);
    plans.setTestsAt(plan.id, 'end', me);
    // Written now, not after a guessed 30 ms (macOS CI's runner was slower than that).
    plans.flush();
    const again = new Plans({ store: new Store(initialState('room')), dir });
    expect(again.get(plan.id)?.testsAt).toBe('end');
  });

  // #695: the check named Beluga's own Mac e2e (`npm run e2e` in packages/mac) for every project.
  it('never names a project-specific suite: the checker finds the project’s own commands', () => {
    for (const note of [checkTestsNote({ testsAt: 'milestone' }, false), checkTestsNote({ testsAt: 'end' }, true)]) {
      expect(note).not.toMatch(/packages\/mac|npm run e2e|Mac e2e/);
      expect(note).toMatch(/CLAUDE\.md/);
      expect(note).toMatch(/has no e2e/);
    }
  });
});
