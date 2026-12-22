import { describe, expect, it } from 'vitest';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { planView } from '../src/core/plans/progress.js';
import { NO_BOARD } from '../src/core/board/model.js';
import { planDoneOr } from '../src/shared/plan-done.js';
import { branchFlow, gateId, graphShape, groupId, headline, planStatus, waitingMilestones } from '../packages/mac/src/plans/plans-model.js';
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

describe('the plan graph’s shape', () => {
  it('a gate leads only to the milestones that wait on it (side by side ones get no line)', () => {
    const three = normalizeBody({ ...body, milestones: [...body.milestones, { id: 'three', title: 'Three', tasks: [{ id: 'f', title: 'F' }] }, { id: 'four', title: 'Four', dependsOn: ['one'], tasks: [{ id: 'g', title: 'G' }] }] });
    const next = graphShape(plan({ draft: three })).edges.filter((e) => e.kind === 'next').map((e) => `${e.from}>${e.to}`);
    expect(next).toEqual([`${gateId('one')}>${groupId('two')}`, `${gateId('one')}>${groupId('four')}`]);
  });

  it('one that waits on several gets lines only from the nearest (no line past a milestone in between)', () => {
    const fan = normalizeBody({
      ...body,
      milestones: [
        { id: 'a', title: 'A', dependsOn: [], tasks: [{ id: 'ta', title: 'TA' }] },
        { id: 'b', title: 'B', dependsOn: [], tasks: [{ id: 'tb', title: 'TB' }] },
        { id: 'c', title: 'C', dependsOn: [], tasks: [{ id: 'tc', title: 'TC' }] },
        { id: 'left', title: 'Leftovers', dependsOn: ['a', 'b'], tasks: [{ id: 'tl', title: 'TL' }] },
        { id: 'end', title: 'End', dependsOn: ['a', 'b', 'c', 'left'], tasks: [{ id: 'te', title: 'TE' }] },
      ],
    });
    const next = graphShape(plan({ draft: fan })).edges.filter((e) => e.kind === 'next').map((e) => `${e.from}>${e.to}`);
    expect(next).toEqual([`${gateId('a')}>${groupId('left')}`, `${gateId('b')}>${groupId('left')}`, `${gateId('c')}>${groupId('end')}`, `${gateId('left')}>${groupId('end')}`]);
  });
});

describe('words for a plan', () => {
  it('the canvas opens on the milestone that waits for you, if one does', () => {
    const running = (over: Partial<Plan>) => waitingMilestones(planView(plan({ status: 'active', body, draft: undefined, ...over }), NO_BOARD));
    const [first] = body.milestones;
    expect(running({ runs: { [first!.id]: { check: { at: 1, by: { kind: 'claude', owner: 'p-me', ownerName: 'Kay' }, verdict: 'pass', notes: '' } } } })).toEqual([first!.id]);
    expect(running({ paused: true })).toEqual([]);
    // A draft whose task has no project yet: that's yours to pick before you approve.
    const placed = { ...body, milestones: body.milestones.map((m) => ({ ...m, tasks: m.tasks.map(({ project, ...t }) => (t.id === 'e' || !project ? t : { ...t, project })) })) };
    expect(waitingMilestones(planView(plan({ draft: placed }), NO_BOARD))).toEqual(['two']);
    expect(waitingMilestones(planView(plan(), NO_BOARD))).toEqual([]);
  });

  it('a closed plan reads as closed, not as one to approve or resume', () => {
    const draft = planView(plan({ closedAt: 5 }), NO_BOARD);
    const paused = planView(plan({ status: 'active', body, draft: undefined, paused: true, closedAt: 5 }), NO_BOARD);
    for (const v of [draft, paused]) {
      expect(planStatus(v)).toEqual({ label: 'Closed', tone: 'muted' });
      expect(headline(v).who).toBe('beluga');
    }
  });

  it('a done plan with its PR open waits on GitHub, not on you; with nothing opened yet, Ship is yours', () => {
    const next = { kind: 'ship', branch: 'beluga/plan' } as const;
    const done = (along: Plan['along']): Plan => plan({ status: 'done', body, draft: undefined, along });
    const open = { number: 7, url: 'u', state: 'OPEN', title: 't', draft: false } as never;
    expect(planStatus({ plan: done({ app: { pr: open } } as never), next })).toEqual({ label: 'PR open', tone: 'info' });
    expect(planStatus({ plan: done(undefined), next })).toEqual({ label: 'Ready to ship', tone: 'accent' });
  });
});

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

  it('a milestone whose merge failed says why, in the headline and the flow', () => {
    const p = active({ runs: { one: { mergeFailed: { at: 1, reason: 'plan/p is checked out with uncommitted changes' } } } });
    const v = planView(p, NO_BOARD);
    expect(branchFlow(v).find((s) => s.id === 'one')).toMatchObject({ state: 'problem', detail: 'couldn’t merge: plan/p is checked out with uncommitted changes' });
  });
});
