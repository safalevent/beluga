import { describe, expect, it } from 'vitest';
import { boardOf, reposOf } from '../src/core/board/model.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { allTasks } from '../src/core/plans/model.js';
import { planningBrief } from '../src/core/plans/prompt.js';
import { PLANS_API } from '../src/ipc/plans-api.js';
import { planPageView } from '../src/companion/views.js';
import { PlanView } from '../src/companion/protocol.js';
import { branchFlow } from '../packages/mac/src/plans/plans-model.js';
import { waitFor } from './helpers.js';
import { BODY, fakeGit, setup, tick, ws } from './plan-repos-kit.js';

/** BLG-1182: one plan across several projects. BLG-1183: a plan's task names the project it runs in. */

async function drafted(body: BodyInput) {
  const t = setup();
  const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
  const said = t.work.forRun(plan.home, 'p-me')!.tools!.write(body);
  return { ...t, plan, said };
}

describe('a plan task names its project (BLG-1183)', () => {
  it('by name: kept as the project’s id; a task that names none runs in the chat’s project', async () => {
    const t = await drafted(BODY({ web: 'BOB-WEB' }));
    const tasks = allTasks(t.plans.need(t.plan.id).draft);
    expect(tasks.find((x) => x.task.id === 'client')!.task.project).toBe('web');
    expect(tasks.find((x) => x.task.id === 'server')!.task.project).toBe('api');
  });

  it('a project that isn’t here is refused, naming the ones that are', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys' });
    expect(() => t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY({ web: 'bob-ios' }))).toThrow(/no project “bob-ios”.*bob-api, bob-web, bob-app/);
  });

  it('approved: each task runs in its own project, and they all sit on one board', async () => {
    const t = await drafted(BODY({ web: 'bob-web' }));
    t.work.approve(t.plan.id);
    const issues = t.store.getState().board.issues;
    const client = issues.find((i) => i.title === 'Passkey button')!;
    const server = issues.find((i) => i.title === 'WebAuthn endpoints')!;
    expect(client.projectId).toBe('web');
    expect(boardOf(client)).toBe(boardOf(server));
    expect(reposOf(t.store.getState().board, boardOf(client))).toEqual(['api', 'web']);
    expect(server.projectId).toBe('api');
    expect(client.key.split('-')[0]).toBe(server.key.split('-')[0]);
  });

  it('your edit moves a task to another project and back (plans.edit takes a name or null)', async () => {
    const t = await drafted(BODY());
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: 'bob-web' } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBe('web');
    t.work.edit(t.plan.id, [{ op: 'update_task', id: 'client', patch: { project: null } }]);
    expect(allTasks(t.plans.need(t.plan.id).draft).find((x) => x.task.id === 'client')!.task.project).toBe('api');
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

  it('one agent: a worktree in each project, all from the plan’s branch', async () => {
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
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr' });
  });

  it('a closed plan opens no pull request in any project; the ones open when it closed are followed to main', async () => {
    const t = await running();
    await t.finish();
    const me = { kind: 'person', id: 'p-me', name: 'Kay' } as const;
    await t.work.openPr(t.plan.id);
    t.plans.close(t.plan.id, me);
    await expect(t.work.openPr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergeLocal(t.plan.id)).rejects.toThrow(/closed/);
    expect(t.log).toMatchObject({ opened: ['api', 'web'], merges: [], local: [] });
    for (const p of ['api', 'web']) t.prs.set(p, { ...t.prs.get(p)!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Passkey button').status).toBe('done');
    expect(t.plans.need(t.plan.id)).toMatchObject({ along: { web: { shipped: { number: 2 } } }, shipped: { how: 'pr' } });
  });
});

describe('a task in a second project joins a milestone at work', () => {
  /** A milestone at work in the API with its one task In Review, then a task for the web app added to it. */
  async function joined(making?: () => Promise<void>) {
    const t = setup({ git: fakeGit().git, making: async (p) => (p === 'web' ? making?.() : undefined) });
    const plan = await t.work.create({ projectId: 'api', goal: 'Passkeys', autonomy: 'gated' });
    const body = BODY();
    t.work.forRun(plan.home, 'p-me')!.tools!.write({ ...body, milestones: [{ ...body.milestones[0]!, tasks: [{ id: 'server', title: 'WebAuthn endpoints' }] }] });
    t.work.approve(plan.id);
    const agent = () => t.plans.need(plan.id).runs.m1?.agent;
    await waitFor(() => t.asked.some((a) => a.channel === `ws:${agent()?.worktree}`));
    const issue = (title: string) => t.board.list().find((i) => i.title === title)!;
    const w = `ws:${agent()!.worktree}`;
    const run = (event: 'started' | 'done', id: string) => t.store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: id, requester: 'p-me', event, text: '', ts: Date.now(), channel: w });
    run('started', 'r1');
    t.board.update(issue('WebAuthn endpoints').id, { status: 'in_review' }, t.boardWork.myClaude());
    run('done', 'r1');
    const before = t.asked.length;
    t.work.edit(plan.id, [{ op: 'add_task', milestone: 'm1', task: { id: 'client', title: 'Passkey button', project: 'bob-web', blockedBy: ['server'] } }]);
    if (t.plans.need(plan.id).draft) t.work.approve(plan.id);
    const web = () => t.made.filter((m) => m.projectId === 'web').length;
    const sent = () => t.asked.slice(before).filter((a) => a.channel === w);
    return { ...t, plan, agent, issue, web, sent };
  }

  it('passes that overlap make one worktree there; it is on the run before the agent is sent on, once', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((r) => (release = r));
    const t = await joined(() => held);
    await waitFor(() => t.web() > 0);
    for (let i = 0; i < 5; i++) {
      t.work.pilot.tick();
      await tick();
    }
    expect([t.web(), t.sent().length]).toEqual([1, 0]);
    release();
    await waitFor(() => t.sent().length > 0);
    await tick(10);
    const along = t.agent()!.along!;
    expect([t.web(), t.sent().length, along.length]).toEqual([1, 1, 1]);
    expect(t.issue('Passkey button').worktrees).toEqual([along[0]!.worktree]);
    expect(t.agent()).toMatchObject({ tasks: ['server', 'client'] });
    expect(t.agent()!.making).toBeUndefined();
  });

  it('one that can’t be made isn’t tried again on every pass; Start tries it again', async () => {
    let full = true;
    const t = await joined(async () => {
      if (full) throw new Error('No space left');
    });
    await waitFor(() => t.web() > 0);
    for (let i = 0; i < 5; i++) {
      t.work.pilot.tick();
      await tick();
    }
    expect([t.web(), t.sent().length]).toEqual([1, 0]);
    full = false;
    await t.work.pilot.startNow(t.plan.id, 'client', { kind: 'person', id: 'p-me', name: 'Kay' });
    expect([t.web(), t.sent().length, t.agent()!.along?.length]).toEqual([2, 1, 1]);
  });

  it('after a restart, one that was made and not recorded is used; nothing is linked before the projects are read', async () => {
    const t = await joined(() => new Promise<void>(() => undefined));
    await waitFor(() => Boolean(t.agent()?.making?.web));
    const id = t.agent()!.making!.web!;
    t.work.pilot.stop();
    const projects = t.store.getState().projects;
    t.store.dispatch({ type: 'projects', projects: [] });
    const next = t.restarted();
    next.pilot.tick();
    await tick();
    expect(t.issue('Passkey button').worktrees).toEqual([]);
    t.store.dispatch({ type: 'projects', projects: projects.map((p) => (p.id === 'web' ? { ...p, workspaces: [ws(id, 'web', 'made', 'worktree')] } : p)) });
    await waitFor(() => t.sent().length > 0);
    expect(t.web()).toBe(1);
    expect(t.agent()!.along).toMatchObject([{ project: 'web', worktree: id }]);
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
    expect(tasks.find((x) => x.id === 'server')!.project).toBe('bob-api');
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
