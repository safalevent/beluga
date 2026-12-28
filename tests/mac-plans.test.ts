import { describe, expect, it } from 'vitest';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { planView } from '../src/core/plans/progress.js';
import { NO_BOARD } from '../src/core/board/model.js';
import { planDoneOr } from '../src/shared/plan-done.js';
import { branchFlow } from '../packages/mac/src/plans/plans-model.js';
import { shipAction } from '../src/core/plans/ship.js';
import type { PlanPr } from '../src/core/plans/model.js';

/** The Plans screens' pure parts, the board's drag, and the composer's modes. */

const body = normalizeBody({
  title: 'P',
  goal: 'g',
  milestones: [
    { id: 'one', title: 'One', criteria: ['works'], tasks: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', blockedBy: ['a'] }, { id: 'c', title: 'C' }] },
    { id: 'two', title: 'Two', tasks: [{ id: 'd', title: 'D', blockedBy: ['b'] }, { id: 'e', title: 'E', blockedBy: ['d'] }] },
  ],
}, undefined, 'x');
const plan = (over: Partial<Plan> = {}): Plan => ({ id: 'p', defaultProject: 'x', perRepo: true, home: 'ws:h', status: 'draft', draft: body, draftRev: 1, autonomy: 'gated', maxParallel: 3, testsAt: 'milestone', paused: false, runs: {}, activity: [], createdAt: 0, updatedAt: 0, ...over });

describe('shipping the plan: its pull request, conflicts with main, and where the work goes', () => {
  const pr = (over: Partial<PlanPr> = {}): PlanPr => ({ number: 7, url: 'https://github.com/x/y/pull/7', state: 'OPEN', title: 'P', draft: false, checks: 'passing', ...over });
  const active = (over: Partial<Plan> = {}): Plan => plan({ status: 'active', body, draft: undefined, branch: 'plan/p', ...over });

  it('the last step follows the PR: open it, bring main in when it conflicts, wait on Claude, merge now or once checks pass', () => {
    expect(shipAction(undefined)).toEqual({ kind: 'open', again: false });
    expect(shipAction({ pr: pr({ state: 'CLOSED' }) })).toEqual({ kind: 'open', again: true });
    expect(shipAction({ pr: pr({ conflicts: true }) })).toEqual({ kind: 'resolve' });
    expect(shipAction({ mainMerge: { at: 1, main: 'origin/main' }, pr: pr({ conflicts: true }) })).toEqual({ kind: 'catching_up', main: 'origin/main' });
    expect(shipAction({ mainMerge: { at: 1, main: 'origin/main', conflict: { at: 1, dir: '/d', files: ['a.ts'] } }, pr: pr() })).toEqual({ kind: 'fixing', files: ['a.ts'] });
    expect(shipAction({ mainMerge: { at: 1, main: 'origin/main', conflict: { at: 1, dir: '/d', files: ['a.ts'], stuck: true } }, pr: pr() }).kind).toBe('stuck');
    expect(shipAction({ pr: pr({ draft: true }) }).kind).toBe('draft');
    expect(shipAction({ pr: pr({ checks: 'pending' }) }).kind).toBe('wait');
    expect(shipAction({ pr: pr({ review: 'REVIEW_REQUIRED' }) }).kind).toBe('wait');
    expect(shipAction({ pr: pr({ checks: 'pending', autoMerge: true }) }).kind).toBe('queued');
    expect(shipAction({ pr: pr() }).kind).toBe('merge');
    expect(shipAction({ pr: pr({ state: 'MERGED' }) }).kind).toBe('merged');
  });

  it('the last step is the project’s own (beluga.json planDone): a PR on GitHub, else merge here, or tasks to a status, or the agent', () => {
    expect(planDoneOr(undefined, true)).toEqual({ do: 'pr' });
    expect(planDoneOr(undefined, false)).toEqual({ do: 'merge' });
    expect(planDoneOr({ do: 'pr' }, false)).toEqual({ do: 'pr' });
    const merge = planDoneOr(undefined, false);
    expect(shipAction(undefined, merge)).toEqual({ kind: 'local' });
    expect(shipAction({ pr: pr({ state: 'CLOSED' }) }, merge)).toEqual({ kind: 'local' });
    expect(shipAction(undefined, { do: 'status', status: 'in_review' })).toEqual({ kind: 'status', status: 'in_review' });
    expect(shipAction(undefined, { do: 'agent', prompt: 'Move the Jira epic to QA' })).toEqual({ kind: 'agent' });
    // Once it ran, it isn't offered again until something else happens on the plan.
    const step = { do: 'status', status: 'in_review' } as const;
    expect(shipAction(undefined, step, true)).toEqual({ kind: 'ran' });
    expect(shipAction(undefined, step).kind).toBe('status');
    // A PR it has already is still followed.
    expect(shipAction({ pr: pr() }, merge).kind).toBe('merge');
    const v = planView(active(), NO_BOARD);
    expect(branchFlow(v, undefined, () => merge).map((s) => s.kind)).not.toContain('pr');
    expect(branchFlow(v).map((s) => s.kind)).toContain('pr');
  });
});
