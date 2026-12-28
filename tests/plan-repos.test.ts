import { describe, expect, it } from 'vitest';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { allTasks } from '../src/core/plans/model.js';
import { type KitOptions, BODY, fakeGit, setup, tick } from './plan-repos-kit.js';

/** No repo of a plan is special: what it does in git, it does in each repo of its tasks. */

/** A plan across the API and the web app, its one milestone passed (its work on the plan's branch in both). */
async function passed(opts: KitOptions & { readonly change?: (git: PlanGit) => PlanGit } = {}) {
  const g = fakeGit();
  const t = setup({ ...opts, git: opts.change ? opts.change(g.git) : g.git });
  const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'gated' });
  t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-web' }));
  t.work.approve(plan.id);
  for (let i = 0; i < 100 && t.made.length < 2; i++) await tick(5);
  await tick(10);
  const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
  for (const title of ['WebAuthn endpoints', 'Passkey button']) t.board.update(issue(title).id, { status: 'in_review' }, t.boardWork.myClaude());
  await tick(10);
  t.work.pass(plan.id, 'm1');
  for (let i = 0; i < 100 && Object.keys(t.plans.need(plan.id).merging ?? {}).length; i++) await tick(5);
  await tick(10);
  return { ...t, ...g, plan, issue, now: () => t.plans.need(plan.id) };
}

describe('every repo of a plan is treated the same', () => {
  it('main is brought into the plan’s branch in the repo whose pull request conflicts', async () => {
    const into: string[] = [];
    const t = await passed({ change: (git) => ({ ...git, mergeInto: async (p, branch, from) => (from[0] === 'origin/main' && into.push(p), { ok: true, branch }) }) });
    await t.work.openPr(t.plan.id);
    t.prs.set('web', { ...t.prs.get('web')!, conflicts: true });
    await t.work.pilot.pollPrs();
    await t.work.bringInMain(t.plan.id);
    expect(into).toEqual(['web']);
  });

  it('a task that builds on two unmerged ones is combined in its own repo', async () => {
    const asked: string[] = [];
    const t = setup({ workers: 'task', git: fakeGit().git, combine: async (project, _key, _branches, into) => (asked.push(project), { ok: true, branch: into ?? 'x' }) });
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'gated' });
    const web = { project: 'bob-web' };
    t.work.forRun(plan.home, 'p-me')!.tools!.write({ title: 'P', goal: 'g', milestones: [{ id: 'm1', title: 'M', criteria: ['c'], tasks: [{ id: 'a', title: 'A', ...web }, { id: 'b', title: 'B', ...web }, { id: 'c', title: 'C', blockedBy: ['a', 'b'], ...web }] }] });
    t.work.approve(plan.id);
    for (let i = 0; i < 100 && t.made.length < 2; i++) await tick(5);
    await tick(10);
    for (const i of t.board.list().filter((x) => x.title === 'A' || x.title === 'B')) t.board.update(i.id, { status: 'in_review' }, t.boardWork.myClaude());
    for (let i = 0; i < 100 && !asked.length; i++) await tick(5);
    expect(asked).toEqual(['web']);
  });

  it('a task that waits on one in another repo starts from the plan’s branch in its own, never from that other branch', async () => {
    const t = setup({ workers: 'task', git: fakeGit().git });
    const plan = await t.work.create({ goal: 'Passkeys', autonomy: 'gated' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write({ title: 'P', goal: 'g', milestones: [{ id: 'm1', title: 'M', criteria: ['c'], tasks: [{ id: 'a', title: 'A', project: 'bob-api' }, { id: 'b', title: 'B', project: 'bob-web', blockedBy: ['a'] }] }] });
    t.work.approve(plan.id);
    for (let i = 0; i < 100 && !t.made.length; i++) await tick(5);
    await tick(10);
    t.board.update(t.board.list().find((x) => x.title === 'A')!.id, { status: 'in_review' }, t.boardWork.myClaude());
    for (let i = 0; i < 100 && t.made.length < 2; i++) await tick(5);
    expect(t.made.map((m) => [m.projectId, m.base])).toEqual([['api', t.plans.need(plan.id).branch], ['web', t.plans.need(plan.id).branch]]);
  });
});

describe('each task has a repo before the plan is approved', () => {
  it('a draft may leave some open; approving names them, makes nothing, and works once each has one', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ api: 'bob-api' }));
    const boards = () => Object.keys(t.board.state().projects).length;
    const before = boards();
    expect(() => t.work.approve(plan.id)).toThrow(/“Passkey button”/);
    expect(() => t.work.approve(plan.id)).not.toThrow(/WebAuthn/);
    expect([t.board.list().length, boards()]).toEqual([0, before]);
    t.work.edit(plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    expect(t.work.approve(plan.id).status).toBe('active');
  });

  it('a task added to a running plan with no repo waits as a change to approve, and never starts', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ api: 'bob-api', web: 'bob-web' }));
    t.work.approve(plan.id);
    t.work.edit(plan.id, [{ op: 'add_task', milestone: 'm1', task: { id: 'docs', title: 'Write it down' } }]);
    const now = t.plans.need(plan.id);
    expect(allTasks(now.body).map((x) => x.task.id)).not.toContain('docs');
    expect(allTasks(now.draft).map((x) => x.task.id)).toContain('docs');
    expect(() => t.work.approve(plan.id)).toThrow(/“Write it down”/);
  });
});

