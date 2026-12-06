import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { boardOf } from '../src/core/board/model.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { allTasks } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { planningBrief } from '../src/core/plans/prompt.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { PLANS_API } from '../src/ipc/plans-api.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import type { PlanPr } from '../src/core/plans/model.js';
import { planPageView } from '../src/companion/views.js';
import { PlanView } from '../src/companion/protocol.js';
import { branchFlow } from '../packages/mac/src/plans/plans-model.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-1182: one plan across several projects. BLG-1183: a plan's task names the project it runs in. */

const ws = (id: string, projectId: string, name: string, kind: 'chat' | 'worktree'): Workspace =>
  ({ id, projectId, name, path: `/code/${projectId}/${name}`, kind, projectRoot: `/code/${projectId}`, branch: `b/${name}`, createdAt: 0, external: false, askOnly: kind === 'chat' }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/code/${id}`, base: 'main', workspaces: [] });

const tick = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A fake git that says which project each call was for. */
function fakeGit() {
  const log = { ensured: [] as string[], merged: [] as string[], retired: [] as string[], local: [] as string[], opened: [] as string[], merges: [] as string[] };
  const prs = new Map<string, PlanPr>();
  let n = 0;
  const git: PlanGit = {
    ensureBranch: async (p, b) => (log.ensured.push(`${p}:${b}`), { made: true }),
    mergeInto: async (p, into, branches) => (log.merged.push(`${p}:${into}<-${branches.join(',')}`), { ok: true, branch: into }),
    inMain: async () => false,
    retire: async (p, ws) => void log.retired.push(`${p}:${ws ?? ''}`),
    findPr: async (p) => prs.get(p),
    openPr: async (p, _b, title) => {
      log.opened.push(p);
      const pr: PlanPr = { number: ++n, url: `https://github.com/bob/${p}/pull/${n}`, state: 'OPEN', title, draft: false, checks: 'pending' };
      prs.set(p, pr);
      return pr;
    },
    push: async () => undefined,
    mainRef: async () => 'origin/main',
    mergePr: async (p) => {
      log.merges.push(p);
      prs.set(p, { ...prs.get(p)!, state: 'MERGED' });
    },
    mergeLocal: async (p) => (log.local.push(p), { ok: true }),
  };
  return { git, log, prs };
}

export function setup(opts: { git?: PlanGit } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api'), project('web', 'bob-web'), project('app', 'bob-app')] });
  const made: Array<{ projectId: string; name: string; base?: string }> = [];
  let n = 0;
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string, opts: { base?: string } = {}) => {
      made.push({ projectId, name, ...(opts.base ? { base: opts.base } : {}) });
      const w = ws(`w${++n}`, projectId, name, 'worktree');
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat');
      add(w);
      return w;
    },
    renameChat: async () => undefined,
    archive: async () => true,
    manager: { setAgent: () => undefined, find: (id: string) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) },
  } as unknown as WorkspaceController;
  const asked: Array<{ prompt: string; channel: string }> = [];
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null, saveDelayMs: 0 });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel) => void asked.push({ prompt, channel }), intend: () => undefined, delayMs: 0, git: opts.git ?? null });
  return { store, plans, work, made, asked, boardWork, board };
}

const BODY = (projects: { api?: string; web?: string } = {}): BodyInput => ({
  title: 'Sign in with passkeys',
  goal: 'Passkeys across the API and the web app',
  milestones: [
    {
      id: 'm1',
      title: 'Passkeys end to end',
      criteria: ['A passkey signs you in on the web'],
      tasks: [
        { id: 'server', title: 'WebAuthn endpoints', ...(projects.api ? { project: projects.api } : {}) },
        { id: 'client', title: 'Passkey button', ...(projects.web ? { project: projects.web } : {}) },
      ],
    },
  ],
});

async function drafted(body: BodyInput) {
  const t = setup();
  const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
  const said = t.work.forRun(plan.home, 'p-me')!.tools!.write(body);
  return { ...t, plan, said };
}

describe('a plan task names its project (BLG-1183)', () => {
  it('by name: kept as the project’s id; the plan’s own project is left out', async () => {
    const t = await drafted(BODY({ api: 'bob-api', web: 'BOB-WEB' }));
    const tasks = allTasks(t.plans.need(t.plan.id).draft);
    expect(tasks.find((x) => x.task.id === 'client')!.task.project).toBe('web');
    expect(tasks.find((x) => x.task.id === 'server')!.task.project).toBeUndefined();
  });

  it('a project that isn’t here is refused, naming the ones that are', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    expect(() => t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-ios' }))).toThrow(/no project “bob-ios”.*bob-api, bob-web, bob-app/);
  });

  it('approved: the task sits on the plan’s board and runs in its own project', async () => {
    const t = await drafted(BODY({ web: 'bob-web' }));
    t.work.approve(t.plan.id);
    const issues = t.store.getState().board.issues;
    const client = issues.find((i) => i.title === 'Passkey button')!;
    const server = issues.find((i) => i.title === 'WebAuthn endpoints')!;
    expect(client.projectId).toBe('web');
    expect(boardOf(client)).toBe('api');
    expect(server.projectId).toBe('api');
    expect(client.key.split('-')[0]).toBe(server.key.split('-')[0]);
  });

  it('your edit moves a task to another project and back (plans.edit takes a name or null)', async () => {
    const t = await drafted(BODY());
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBe('web');
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: null } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBeUndefined();
    expect(PLANS_API['plans.edit'].args.safeParse(['pl_1', [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]]).success).toBe(true);
  });

  it('a task not started yet that moves project runs in the new one (your change to an approved plan applies at once)', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY());
    t.work.approve(plan.id);
    t.work.edit(plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    await tick();
    const client = t.store.getState().board.issues.find((i) => i.title === 'Passkey button')!;
    expect(client.projectId).toBe('web');
  });

  it('the planner is told the user’s other projects, to read and to name', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    const brief = planningBrief(t.plans.need(plan.id), t.store.getState().board, '', t.store.getState().projects);
    expect(brief).toContain('- bob-web: /code/web');
    expect(brief).toContain('- bob-app: /code/app');
    expect(brief).not.toContain('- bob-api:');
    expect(planningBrief(t.plans.need(plan.id), t.store.getState().board, '')).not.toContain('other projects');
  });
});

describe('a milestone across projects (BLG-1184)', () => {
  async function running() {
    const g = fakeGit();
    const t = setup({ git: g.git });
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'gated' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-web' }));
    t.work.approve(plan.id);
    for (let i = 0; i < 100 && t.made.length < 2; i++) await tick(5);
    await tick(10);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const agent = () => t.plans.need(plan.id).runs.m1?.agent;
    const finish = async () => {
      for (const title of ['WebAuthn endpoints', 'Passkey button']) t.board.update(issue(title).id, { status: 'in_review' }, t.boardWork.myClaude());
      await tick(10);
      t.work.pass(plan.id, 'm1');
      for (let i = 0; i < 100 && Object.keys(t.plans.need(plan.id).merging ?? {}).length; i++) await tick(5);
      await tick(10);
    };
    return { ...t, ...g, plan, issue, agent, finish };
  }

  it('one agent: its worktree in the plan’s project, one in each other project, both from the plan’s branch', async () => {
    const t = await running();
    expect(t.made.map((m) => [m.projectId, m.base])).toEqual([
      ['api', 'plan/sign-in-with-passkeys'],
      ['web', 'plan/sign-in-with-passkeys'],
    ]);
    expect(t.log.ensured).toEqual(['api:plan/sign-in-with-passkeys', 'web:plan/sign-in-with-passkeys']);
    const a = t.agent()!;
    expect(a.along).toEqual([expect.objectContaining({ project: 'web' })]);
    expect(t.issue('Passkey button').worktrees.at(-1)).toBe(a.along![0]!.worktree);
    // Only the milestone's own worktree is asked to work; the other one is edited by that same agent.
    expect(new Set(t.asked.filter((x) => x.channel.startsWith('ws:w')).map((x) => x.channel))).toEqual(new Set([`ws:${a.worktree}`]));
    expect(t.boardWork.alsoIn(a.worktree).map((w) => w.id)).toEqual([a.along![0]!.worktree]);
  });

  it('its brief and its check name the other project’s worktree and tasks', async () => {
    const t = await running();
    const a = t.agent()!;
    const brief = (t.work as unknown as { milestoneBrief(c: string): { brief: string } }).milestoneBrief(`ws:${a.worktree}`).brief;
    expect(brief).toContain(`- bob-web: /code/web/`);
    expect(brief).toContain(t.issue('Passkey button').key);
  });

  it('a task waiting in the other project’s worktree isn’t taken for a stopped one', async () => {
    const t = await running();
    t.board.update(t.issue('Passkey button').id, { status: 'in_progress' }, t.boardWork.myClaude());
    const view = t.work.pilot.view(t.plans.need(t.plan.id));
    const client = view.milestones[0]!.tasks.find((x) => x.task.id === 'client')!;
    expect(client.worktree).toBe(t.agent()!.worktree);
  });

  it('passing merges into the plan’s branch in each project, and clears each project’s worktree away', async () => {
    const t = await running();
    const a = t.agent()!;
    await t.finish();
    expect(t.log.merged).toEqual([`api:plan/sign-in-with-passkeys<-${t.issue('WebAuthn endpoints').branch}`, `web:plan/sign-in-with-passkeys<-${t.issue('Passkey button').branch}`]);
    expect(t.log.retired.sort()).toEqual([`api:${a.worktree}`, `web:${a.along![0]!.worktree}`].sort());
    expect(t.issue('Passkey button').status).toBe('in_plan');
  });

  it('Merge Here merges into main in every project; then the plan is in main', async () => {
    const t = await running();
    await t.finish();
    await t.work.mergeLocal(t.plan.id);
    expect(t.log.local).toEqual(['api', 'web']);
    expect(t.issue('Passkey button').status).toBe('done');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'local' });
  });

  it('one pull request per project; each one merged makes its own tasks Done, and the plan ships with the last', async () => {
    const t = await running();
    await t.finish();
    await t.work.openPr(t.plan.id);
    expect(t.log.opened).toEqual(['api', 'web']);
    expect(t.plans.need(t.plan.id).along?.web?.pr?.number).toBe(2);
    // The web one is merged on GitHub first.
    t.prs.set('web', { ...t.prs.get('web')!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Passkey button').status).toBe('done');
    expect(t.issue('WebAuthn endpoints').status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    await t.work.mergePr(t.plan.id);
    expect(t.log.merges).toEqual(['api']);
    expect(t.issue('WebAuthn endpoints').status).toBe('done');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 1 });
  });
});

describe('a plan across projects on the Mac and the phone (BLG-1185)', () => {
  it('the phone gets each task’s project by name and each project’s pull request, never a folder', async () => {
    const g = fakeGit();
    const t = setup({ git: g.git });
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-web' }));
    t.work.approve(plan.id);
    await tick(10);
    t.plans.setAlong(plan.id, 'web', { pr: { number: 9, url: 'https://github.com/bob/web/pull/9', state: 'OPEN', title: 'Passkeys', draft: false, checks: 'pending' } });
    const page = planPageView(t.store.getState(), plan.id)!;
    const tasks = page.milestones[0]!.tasks;
    expect(tasks.find((x) => x.id === 'client')!.project).toBe('bob-web');
    expect(tasks.find((x) => x.id === 'server')!.project).toBeUndefined();
    expect(page.prs).toEqual([
      { project: 'bob-api', state: 'NONE' },
      { project: 'bob-web', number: 9, url: 'https://github.com/bob/web/pull/9', state: 'OPEN' },
    ]);
    expect(JSON.stringify(page)).not.toContain('/code/');
    expect(PlanView.safeParse(page).success).toBe(true);
  });

  it('a plan in one project sends neither', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY());
    const page = planPageView(t.store.getState(), plan.id)!;
    expect(page.prs).toBeUndefined();
    expect(page.milestones[0]!.tasks.every((x) => x.project === undefined)).toBe(true);
  });

  it('the Mac’s branch view has a pull request line per project, named', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'step' });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-web' }));
    t.work.approve(plan.id);
    t.plans.setBranch(plan.id, 'plan/passkeys', true);
    t.plans.setAlong(plan.id, 'web', { shipped: { at: 1, how: 'local' } });
    const names = (id: string) => t.store.getState().projects.find((p) => p.id === id)?.name;
    const flow = branchFlow(t.work.pilot.view(t.plans.need(plan.id)), names).filter((s) => s.kind === 'pr');
    expect(flow.map((s) => [s.label, s.state])).toEqual([
      ['Pull request in bob-api', 'waiting'],
      ['Pull request in bob-web', 'done'],
    ]);
  });
});
