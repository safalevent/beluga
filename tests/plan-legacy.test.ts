import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { allTasks, planProjects } from '../src/core/plans/model.js';
import { fakeGit, setup, tick } from './plan-repos-kit.js';

/** Plans saved when a plan had a main project: they open with their state where it was, and an older Beluga still reads what this one saves. */

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const task = (id: string, project?: string) => ({ id, title: id, acceptance: [], blockedBy: [], ...(project ? { project } : {}) });
const pr = (number: number) => ({ number, url: `https://github.com/bob/x/pull/${number}`, state: 'OPEN', title: 'P', draft: false, checks: 'passing' });
/** As saved by a Beluga from before: running, in its main project (api) and one more (web), each with its pull request. */
const OLD = {
  id: 'pl_old',
  projectId: 'api',
  home: 'ws:c9',
  status: 'active',
  body: { title: 'Passkeys', goal: 'g', milestones: [{ id: 'm1', title: 'M', criteria: ['c'], tasks: [task('server'), task('client', 'web')] }] },
  draftRev: 1,
  autonomy: 'gated',
  maxParallel: 3,
  testsAt: 'milestone',
  paused: false,
  branch: 'plan/passkeys',
  pr: pr(7),
  mainMerge: { at: 1, main: 'origin/main' },
  shippedBefore: [3],
  along: { web: { pr: pr(8) } },
  runs: { m1: { passedAt: 5 } },
  activity: [],
  createdAt: 1,
  updatedAt: 1,
};

function open(plans: readonly unknown[]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-legacy-'));
  dirs.push(dir);
  const file = path.join(dir, 'plans.json');
  writeFileSync(file, JSON.stringify({ version: 1, plans }));
  return { ...setup({ dir, git: fakeGit().git }), saved: () => (JSON.parse(readFileSync(file, 'utf8')) as { plans: Array<Record<string, unknown>> }).plans };
}

describe('a plan saved by an older Beluga', () => {
  it('keeps running: a task that named no project runs in the old main one, whose state is that repo’s', () => {
    const plan = open([OLD]).plans.need('pl_old');
    expect(allTasks(plan.body).map((t) => t.task.project)).toEqual(['api', 'web']);
    expect(planProjects(plan)).toEqual(['api', 'web']);
    expect(plan.along).toMatchObject({ api: { pr: { number: 7 }, mainMerge: { main: 'origin/main' }, shippedBefore: [3] }, web: { pr: { number: 8 } } });
    expect(plan).toMatchObject({ defaultProject: 'api', board: 'api' });
  });

  it('a draft in one project can be approved as it is, onto that project’s board', () => {
    const { body, pr: _pr, along: _along, branch: _b, mainMerge: _m, shippedBefore: _s, ...rest } = OLD;
    const t = open([{ ...rest, status: 'draft', draft: { ...body, milestones: [{ ...body.milestones[0]!, tasks: [task('server')] }] }, runs: {} }]);
    t.work.approve('pl_old');
    expect(t.board.list().find((i) => i.title === 'server')).toMatchObject({ projectId: 'api', status: 'todo' });
  });

  it('one that shipped from one repo stays shipped', () => {
    const one = { ...OLD, status: 'done', along: undefined, mainMerge: undefined, pr: { ...pr(7), state: 'MERGED' }, shipped: { at: 9, how: 'pr', number: 7 }, body: { ...OLD.body, milestones: [{ ...OLD.body.milestones[0]!, tasks: [task('server')] }] } };
    expect(open([one]).plans.need('pl_old').along?.api?.shipped).toMatchObject({ number: 7 });
  });
});

describe('going back to an older Beluga', () => {
  it('finds each plan’s project and that project’s pull request where it looks for them; what it changes there is kept on the way back', async () => {
    const t = open([OLD]);
    t.plans.setPr('pl_old', 'api', { ...pr(7), checks: 'failing' } as never);
    t.plans.flush();
    const [saved] = t.saved();
    expect(saved).toMatchObject({ projectId: 'api', pr: { number: 7, checks: 'failing' }, along: { web: { pr: { number: 8 } } } });
    // It merged the pull request, and knows nothing of `along.api`.
    const again = open([{ ...saved, pr: { ...pr(7), state: 'MERGED' } }]).plans.need('pl_old');
    expect(again.along?.api?.pr?.state).toBe('MERGED');
  });

  it('a plan with no project at all still has one it can read', async () => {
    const t = open([]);
    const plan = await t.work.create({ goal: 'Somewhere' });
    await tick();
    t.plans.flush();
    expect(t.saved()).toMatchObject([{ id: plan.id, projectId: 'chats' }]);
    expect(open(t.saved()).plans.need(plan.id).defaultProject).toBeUndefined();
  });
});
