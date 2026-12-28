import { describe, expect, it, vi } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { type BodyInput, PlanError, normalizeBody } from '../src/core/plans/edit.js';
import { diffBodies, milestoneDeps } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { planView, tidyOffer } from '../src/core/plans/progress.js';
import { PlansWork, type PlansWorkDeps } from '../src/core/plans/work.js';
import type { CombineResult } from '../src/workspaces/git.js';
import type { PlanGit } from '../src/core/plans/plan-git.js';
import { waitFor } from './helpers.js';
import type { PlanPr } from '../src/core/plans/model.js';
import type { PlanDone } from '../src/shared/plan-done.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { planOf } from '../src/core/plans/owner.js';
import { createPlanToolDefs } from '../src/agent/plan-tools.js';

/** Plans: drafts that stay off the board, approving onto it, and the scheduler running them. */

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree', extra: Partial<Workspace> = {}): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `klaud/${name}`, createdAt: 0, external: false, ...extra }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup(opts: { sendOn?: PlansWorkDeps['sendOn']; combine?: PlansWorkDeps['combine']; git?: PlanGit; titlePlan?: (goal: string) => Promise<string | undefined>; workers?: 'milestone' | 'task'; forYou?: PlansWorkDeps['forYou']; cancel?: PlansWorkDeps['cancel']; rescueMs?: number; now?: () => number } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api', [ws('main', 'api', 'bob-api', 'chat', { askOnly: true } as Partial<Workspace>)])] });
  const listeners: Array<(e: WorktreeEvent) => void> = [];
  const asked: Array<{ prompt: string; channel: string; echo: boolean; chain?: { chainId: string; hop: number } }> = [];
  const made: Array<{ name: string; base?: string; quiet?: boolean }> = [];
  const archived: string[] = [];
  let n = 0;
  const add = (w: Workspace): void => {
    store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  };
  const controller = {
    onWorktree: (l: (e: WorktreeEvent) => void) => {
      listeners.push(l);
      return () => undefined;
    },
    newWorktree: async (projectId: string, name: string, opts: { base?: string; quiet?: boolean } = {}) => {
      made.push({ name, ...opts });
      const w = ws(`w${++n}`, projectId, name);
      add(w);
      listeners.forEach((l) => l({ kind: 'created', ws: w }));
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title, 'chat', { askOnly: true } as Partial<Workspace>);
      add(w);
      return w;
    },
    renameChat: async (id: string, name: string) => {
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === id ? { ...w, name } : w)) })) });
    },
    retire: async (id: string) => {
      archived.push(id);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => ({ ...p, workspaces: p.workspaces.map((w) => (w.id === id ? { ...w, archived: true } : w)) })) });
      return true;
    },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: (prompt, channel) => void asked.push({ prompt, channel, echo: true }) });
  const plans = new Plans({ store, dir: null });
  const intents: unknown[] = [];
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: (prompt, channel, echo, chain) => `ask-${asked.push({ prompt, channel, echo, ...(chain ? { chain } : {}) })}`, intend: (i) => void intents.push(i), delayMs: 0, ...(opts.sendOn ? { sendOn: opts.sendOn } : {}), ...(opts.combine ? { combine: opts.combine } : {}), ...(opts.git ? { git: opts.git } : {}), ...(opts.titlePlan ? { titlePlan: opts.titlePlan } : {}), ...(opts.workers ? { workers: opts.workers } : {}), ...(opts.forYou ? { forYou: opts.forYou } : {}), ...(opts.cancel ? { cancel: opts.cancel } : {}), ...(opts.rescueMs !== undefined ? { rescueMs: opts.rescueMs } : {}), ...(opts.now ? { now: opts.now } : {}) });
  const claude = boardWork.myClaude();
  const me = boardWork.me();
  /** Claude in a worktree finishes its run, or works. */
  const run = (channel: string, status: 'started' | 'done', id = `r-${Math.random()}`): void => store.dispatch({ type: 'agent_event', owner: 'p-me', requestId: id, requester: 'p-me', event: status, text: '', ts: Date.now(), channel });
  return { store, board, boardWork, plans, work, asked, made, archived, intents, claude, me, run, add, controller };
}

const BODY: BodyInput = {
  title: 'Payments',
  goal: 'Take payments',
  milestones: [
    {
      id: 'safe',
      title: 'Safe payments',
      criteria: ['401 without a session', 'A replayed webhook charges once'],
      tasks: [
        { id: 'auth', title: 'Auth on payment routes', goal: 'Only signed-in users pay.', acceptance: ['401 without session'], touches: ['src/auth'], estimate: 3 },
        { id: 'retries', title: 'Idempotent webhooks', acceptance: '- [ ] each event once\n- [ ] backoff', touches: ['src/webhooks'], estimate: 5 },
        { id: 'receipts', title: 'Receipts once', blockedBy: ['retries'], touches: ['src/email'] },
      ],
    },
    { id: 'refunds', title: 'Refunds', criteria: ['A refund works end to end'], tasks: [{ id: 'refund-api', title: 'Refund endpoint', blockedBy: ['auth', 'retries'] }, { id: 'keys', title: 'Live keys', assignee: 'me' }] },
  ],
};

describe('writing a plan', () => {
  it('refuses loops, unknown blockers and blockers in a later milestone', () => {
    const loop = { title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A', blockedBy: ['b'] }, { id: 'b', title: 'B', blockedBy: ['a'] }] }] };
    expect(() => normalizeBody(loop)).toThrow(/loop: a → b → a|loop/);
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M', tasks: [{ id: 'a', title: 'A', blockedBy: ['zz'] }] }] })).toThrow(PlanError);
    expect(() => normalizeBody({ title: 'P', goal: '', milestones: [{ title: 'M1', tasks: [{ id: 'a', title: 'A', blockedBy: ['b'] }] }, { title: 'M2', tasks: [{ id: 'b', title: 'B' }] }] })).toThrow(/later milestone/);
  });
});

describe('a plan on the board: the plan, its milestones as epics, their tasks under them (BLG-471)', () => {
  const approved = () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    const get = (id: string) => t.board.need(id);
    const byTitle = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    return { ...t, plan, get, byTitle, epics: () => t.plans.need(plan.id).epics! };
  };

  it('approving makes an epic for the plan and one per milestone under it, with each milestone’s tasks under that', () => {
    const t = approved();
    const e = t.epics();
    expect(t.get(e.plan)).toMatchObject({ title: 'Payments', origin: 'plan', status: 'todo' });
    expect(t.get(e.plan).plan).toBeUndefined();
    expect(t.get(e.milestones.safe!)).toMatchObject({ title: 'Safe payments', parent: e.plan, status: 'todo' });
    // A milestone that waits on another starts in the Backlog, like its tasks.
    expect(t.get(e.milestones.refunds!)).toMatchObject({ title: 'Refunds', parent: e.plan, status: 'backlog' });
    expect(t.get(e.milestones.refunds!).brief.context).toContain('A refund works end to end');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) expect(t.byTitle(title).parent).toBe(e.milestones.safe);
    for (const title of ['Refund endpoint', 'Live keys']) expect(t.byTitle(title).parent).toBe(e.milestones.refunds);
  });

  it('changing the plan keeps it true: a renamed milestone, a moved task, a sub-task under its own parent, a milestone taken out', () => {
    const t = approved();
    const e = t.epics();
    t.work.edit(t.plan.id, [
      { op: 'update_milestone', id: 'safe', title: 'Safe payments, everywhere' },
      { op: 'move_task', id: 'receipts', milestone: 'refunds' },
      { op: 'add_task', milestone: 'safe', task: { id: 'sub', title: 'Sub', parent: 'auth' } },
    ]);
    expect(t.get(e.milestones.safe!).title).toBe('Safe payments, everywhere');
    expect(t.byTitle('Receipts once').parent).toBe(e.milestones.refunds);
    expect(t.byTitle('Sub').parent).toBe(t.byTitle('Auth on payment routes').id);
    // The same epics: nothing made twice.
    expect(t.epics()).toEqual(e);
    t.work.edit(t.plan.id, [{ op: 'remove_milestone', id: 'refunds' }]);
    expect(t.get(e.milestones.refunds!).status).toBe('canceled');
    expect(t.epics().milestones.refunds).toBeUndefined();
  });
});

describe('a draft stays off the board until approved', () => {
  it('Claude writes the draft; the board has nothing; Approve puts it all there', () => {
    const { store, plans, work, claude } = setup();
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    const tools = work.forRun('ws:main', 'p-me')!.tools!;
    expect(tools.write(BODY)).toContain('nothing is on the board until then');
    expect(store.getState().board.issues).toHaveLength(0);
    work.approve(plan.id);
    const issues = store.getState().board.issues;
    // Its 5 tasks, and its shape: an epic for the plan, one for each of its 2 milestones.
    expect(issues.filter((i) => i.plan)).toHaveLength(5);
    expect(issues).toHaveLength(8);
    const byTitle = (t: string) => issues.find((i) => i.title === t)!;
    // The milestone being worked on is Ready (todo); later ones wait in the Backlog.
    expect(byTitle('Auth on payment routes')).toMatchObject({ status: 'todo', origin: 'plan', estimate: 3, plan: { id: plan.id, milestone: 'safe', task: 'auth' } });
    // Claude's plan tasks are no one's (a task is for a person, BLG-278); yours are yours.
    expect(byTitle('Auth on payment routes').assignee).toBeUndefined();
    expect(byTitle('Refund endpoint').status).toBe('backlog');
    expect(byTitle('Live keys').assignee).toMatchObject({ kind: 'person', id: 'p-me' });
    expect(byTitle('Receipts once').blockedBy).toEqual([byTitle('Idempotent webhooks').id]);
    expect(byTitle('Idempotent webhooks').brief.acceptance).toBe('- [ ] each event once\n- [ ] backoff');
    expect(plans.need(plan.id)).toMatchObject({ status: 'active' });
    expect(plans.need(plan.id).draft).toBeUndefined();
  });

  it('changes to an approved plan are proposed; applying them adds, rewrites (ticks kept) and cancels', () => {
    const { store, board, plans, work, claude, me } = setup();
    const plan = plans.create({ projectId: 'api', home: 'ws:main' }, claude);
    const tools = work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    work.approve(plan.id);
    const retries = store.getState().board.issues.find((i) => i.title === 'Idempotent webhooks')!;
    board.editBrief(retries.id, 'acceptance', '- [x] each event once\n- [ ] backoff', me);
    expect(tools.update([{ op: 'add_task', milestone: 'safe', task: { id: 'alerts', title: 'Alerts' } }, { op: 'remove_task', id: 'keys' }, { op: 'update_task', id: 'retries', patch: { acceptance: ['each event once', 'backoff', 'a replay test'] } }])).toContain('the user reviews the changes');
    expect(store.getState().board.issues.some((i) => i.title === 'Alerts')).toBe(false);
    const d = diffBodies(plans.need(plan.id).body, plans.need(plan.id).draft);
    expect(d).toMatchObject({ added: ['alerts'], removed: ['keys'], changed: ['retries'] });
    work.approve(plan.id);
    const after = store.getState().board.issues;
    expect(after.find((i) => i.title === 'Alerts')?.status).toBe('todo');
    expect(after.find((i) => i.title === 'Live keys')).toMatchObject({ status: 'canceled' });
    expect(after.find((i) => i.title === 'Live keys')!.plan).toBeUndefined();
    expect(board.need(retries.id).brief.acceptance).toBe('- [x] each event once\n- [ ] backoff\n- [ ] a replay test');
  });
});

describe('running a plan', () => {
  async function running(autonomy: 'step' | 'gated' | 'autopilot' = 'gated', maxParallel = 3, workers: 'milestone' | 'task' = 'milestone') {
    const t = setup({ workers });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.plans.setMaxParallel(plan.id, maxParallel, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    return { ...t, plan };
  }
  const issue = (t: Awaited<ReturnType<typeof running>>, title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;

  it('gated: one Claude for the milestone, started by itself, quietly; it gets every task, the first In Progress', async () => {
    const t = await running('gated');
    expect(t.made.map((m) => m.quiet)).toEqual([true]);
    const w = issue(t, 'Auth on payment routes').worktrees.at(-1);
    expect(issue(t, 'Auth on payment routes').status).toBe('in_progress');
    expect(issue(t, 'Idempotent webhooks')).toMatchObject({ status: 'todo', worktrees: [w] });
    expect(issue(t, 'Receipts once')).toMatchObject({ status: 'todo', worktrees: [w] });
    expect(t.plans.need(t.plan.id).runs.safe?.agent).toMatchObject({ worktree: w, tasks: ['auth', 'retries', 'receipts'] });
    // “Live keys” is the user's: never handed to a Claude.
    expect(issue(t, 'Live keys').worktrees).toEqual([]);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.milestones[0]!.tasks.find((x) => x.task.id === 'receipts')).toMatchObject({ state: 'blocked', why: 'Waits on “Idempotent webhooks”' });
  });

  it('step by step: nothing starts; you start a task', async () => {
    const t = await running('step');
    expect(t.made).toHaveLength(0);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.next.kind).toBe('start');
    expect(await t.work.startTask(t.plan.id, 'auth')).toContain('Started');
    await expect(t.work.startTask(t.plan.id, 'receipts')).rejects.toThrow(/can’t start: Waits on/);
  });

  it.each(['autopilot', 'gated', 'full'] as const)('step by step, switched to %s: the switch starts nothing; your Start does, then it runs its new way', async (to) => {
    const t = await running('step', 3, 'task');
    if (to === 'full') t.work.setFullAuto(t.plan.id, true);
    else t.work.setAutonomy(t.plan.id, to);
    await tick(5);
    await tick(5);
    expect(t.made).toHaveLength(0);
    const plan = t.plans.need(t.plan.id);
    expect(plan.held).toBe(true);
    expect(plan.activity.at(-1)?.text).toMatch(/nothing starts until the user presses Start$/);
    expect(planView(plan, t.store.getState().board).next.kind).toBe('start');
    // The plan's own agent can't start it either: that's the user's press.
    await expect(t.work.pilot.startNow(t.plan.id, 'auth', t.claude)).rejects.toThrow(/waits for the user to press Start/);
    // Start: that task, and from then on the rest starts by itself.
    expect(await t.work.startTask(t.plan.id, 'auth')).toContain('Started');
    expect(t.plans.need(t.plan.id).held).toBeUndefined();
    await tick(5);
    expect(t.made).toHaveLength(2);
    // Switching again on a running plan holds nothing.
    t.work.setAutonomy(t.plan.id, 'gated');
    expect(t.plans.need(t.plan.id).held).toBeUndefined();
  });

  it('a worktree per task (workers: task): what’s ready starts by itself, never a blocked task', async () => {
    const t = await running('gated', 3, 'task');
    expect(t.made.map((m) => m.quiet)).toEqual([true, true]);
    expect(issue(t, 'Auth on payment routes').status).toBe('in_progress');
    expect(issue(t, 'Idempotent webhooks').status).toBe('in_progress');
    expect(issue(t, 'Receipts once').status).toBe('todo');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).milestones[0]!.tasks.find((x) => x.task.id === 'receipts')).toMatchObject({ state: 'blocked' });
  });

  it('finished tasks: a checker of its own checks the criteria; gated waits for you; passing opens the next milestone', async () => {
    const t = await running('gated');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    t.board.update(issue(t, 'Receipts once').id, { status: 'in_review' }, t.claude);
    await tick(5);
    // Not the head Claude's conversation: one made for this milestone's check, folded into the plan.
    const checker = t.plans.need(t.plan.id).runs.safe?.checker;
    expect(checker).toBeDefined();
    expect(t.asked.some((a) => a.channel === 'ws:main' && a.prompt.includes('Check its pass criteria'))).toBe(false);
    const check = t.asked.find((a) => a.channel === `ws:${checker}` && a.prompt.includes('Check its pass criteria'));
    expect(check?.echo).toBe(false);
    expect(check?.prompt).toContain('401 without a session');
    expect(check?.prompt).toContain('You are the checker of milestone');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).current?.state).toBe('checking');
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).next.kind).toBe('checking');
    // The checker reads the plan and records its verdict: nothing else.
    const run = t.work.forRun(`ws:${checker}`, 'p-me')!;
    expect(run.checker).toBe(true);
    expect(run.tools!.only).toEqual(['plan_get', 'plan_gate']);
    expect(createPlanToolDefs(run.tools!).map((d) => d.name)).toEqual(['plan_get', 'plan_gate']);
    expect(() => run.tools!.update([], 'no')).toThrow(/only plan_get and plan_gate/);
    expect(() => run.tools!.gate('refunds', 'pass', 'x')).toThrow(/only/);
    run.tools!.gate('safe', 'pass', '1 ✓ 2 ✓');
    await tick(5);
    const v = planView(t.plans.need(t.plan.id), t.store.getState().board);
    expect(v.current?.milestone.id).toBe('safe');
    expect(v.next.kind).toBe('pass');
    t.work.pass(t.plan.id, 'safe');
    await tick(5);
    // Its checker is done: archived.
    expect(t.archived).toEqual([checker]);
    expect(issue(t, 'Refund endpoint').status).toBe('in_progress');
    // "Live keys" is yours: it waits for you.
    expect(issue(t, 'Live keys').status).toBe('todo');
  });

  it('the head Claude’s conversation stays free: a failed check reaches it with the notes, to add the fix tasks', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await tick(5);
    const checker = t.plans.need(t.plan.id).runs.safe!.checker!;
    expect(t.store.getState().log.some((l) => l.channel === 'ws:main' && l.type === 'system' && /a Claude of its own is checking/.test(l.text))).toBe(true);
    // Folded into the plan, like its home and its worktrees.
    expect(planOf(t.store.getState(), checker)?.id).toBe(t.plan.id);
    const said = t.work.forRun(`ws:${checker}`, 'p-me')!.tools!.gate('safe', 'fail', '2. ✗ Retries aren’t idempotent. Fix: key webhook writes by event id.');
    expect(said).toMatch(/adds the fix tasks/);
    const head = t.asked.filter((a) => a.channel === 'ws:main').at(-1)!;
    expect(head.prompt).toContain('The checker of milestone “Safe payments” failed it');
    expect(head.prompt).toContain('key webhook writes by event id');
    expect(head.prompt).toMatch(/Don't stop to ask the user/);
  });

  it('a check that ends without a verdict is asked once more, then left to you (Autopilot never waits silently)', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await tick(5);
    const channel = `ws:${t.plans.need(t.plan.id).runs.safe!.checker!}`;
    const first = t.asked.findIndex((a) => a.channel === channel);
    t.run(channel, 'started', `ask-${first + 1}`);
    t.run(channel, 'done', `ask-${first + 1}`);
    await tick(5);
    const nudge = t.asked.findIndex((a) => a.channel === channel && a.prompt.includes('ended without a verdict'));
    expect(nudge).toBeGreaterThan(first);
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).current?.state).toBe('checking');
    t.run(channel, 'started', `ask-${nudge + 1}`);
    t.run(channel, 'done', `ask-${nudge + 1}`);
    await tick(5);
    // Not asked a third time: the plan says so.
    expect(t.asked.filter((a) => a.channel === channel && a.prompt.includes('ended without a verdict'))).toHaveLength(1);
    expect(t.plans.need(t.plan.id).activity.at(-1)?.text).toMatch(/ended twice without a verdict/);
  });

  it('Autopilot: a check cut off when Beluga stopped (a restart) goes on from where it was', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'in_review' }, t.claude);
    await vi.waitFor(() => expect(t.plans.need(t.plan.id).runs.safe?.checker).toBeDefined());
    const channel = `ws:${t.plans.need(t.plan.id).runs.safe!.checker!}`;
    await vi.waitFor(() => expect(t.asked.some((a) => a.channel === channel)).toBe(true));
    const first = t.asked.findIndex((a) => a.channel === channel);
    t.run(channel, 'started', `ask-${first + 1}`);
    t.store.dispatch({ type: 'runs_interrupted', owner: 'p-me' });
    t.work.pilot.tick();
    await vi.waitFor(() => expect(t.asked.filter((a) => a.channel === channel && a.prompt.includes('Beluga stopped while you were checking milestone “Safe payments”'))).toHaveLength(1));
    expect(t.plans.need(t.plan.id).activity.some((a) => a.text.includes('was cut off when Beluga stopped: it goes on'))).toBe(true);
  });

  it('autopilot: a passing check moves on by itself; a failing one stops there', async () => {
    const t = await running('autopilot');
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']) t.board.update(issue(t, title).id, { status: 'done' }, t.me);
    await tick(5);
    await tick(5);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.gate('safe', 'fail', 'replay sends two receipts');
    await tick(5);
    expect(planView(t.plans.need(t.plan.id), t.store.getState().board).next.kind).toBe('failed');
    // The milestone's Claude did its turn.
    const w = t.plans.need(t.plan.id).runs.safe!.agent!.worktree;
    t.run(`ws:${w}`, 'started', 'm-1');
    t.run(`ws:${w}`, 'done', 'm-1');
    // Claude adds a fix task: on autopilot it applies at once, and goes to the milestone's Claude.
    expect(tools.update([{ op: 'add_task', milestone: 'safe', task: { id: 'fix', title: 'Fix double receipts' } }])).toContain('Applied at once');
    await tick(5);
    expect(issue(t, 'Fix double receipts').worktrees).toEqual([w]);
    expect(t.made).toHaveLength(1);
    const sent = t.asked.filter((a) => a.channel === `ws:${w}`).at(-1)!;
    expect(sent.prompt).toContain('More tasks for “Safe payments”');
    expect(sent.prompt).toContain(`${issue(t, 'Fix double receipts').key} “Fix double receipts”`);
    t.board.update(issue(t, 'Fix double receipts').id, { status: 'done' }, t.me);
    await tick(5);
    await tick(5);
    expect(t.asked.filter((a) => a.prompt.includes('Check its pass criteria'))).toHaveLength(2);
    tools.gate('safe', 'pass', 'all good');
    await tick(5);
    await tick(5);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(issue(t, 'Refund endpoint').status).toBe('in_progress');
  });

  it('paused: nothing starts', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.plans.setPaused(plan.id, true, t.me);
    t.work.approve(plan.id);
    await tick(5);
    expect(t.made).toHaveLength(0);
    expect(planView(t.plans.need(plan.id), t.store.getState().board).next.kind).toBe('resume');
  });
});

describe('making a plan', () => {
  it('a closed plan stays; here() makes a new draft in the same conversation (BLG-414)', () => {
    const t = setup();
    const old = t.work.here('ws:main');
    t.plans.close(old.id, t.me);
    const next = t.work.here('ws:main');
    expect(next.id).not.toBe(old.id);
    expect(next).toMatchObject({ status: 'draft', home: 'ws:main' });
    expect(t.plans.need(old.id).closedAt).toBeDefined();
  });
});

describe('review fixes', () => {
  it('re-approving keeps what was changed on the board: briefs, canceled tasks', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, t.claude);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    t.work.approve(plan.id);
    const auth = t.store.getState().board.issues.find((i) => i.title === 'Auth on payment routes')!;
    const retries = t.store.getState().board.issues.find((i) => i.title === 'Idempotent webhooks')!;
    t.board.editBrief(auth.id, 'goal', 'Rewritten on the board.', t.me);
    t.board.update(retries.id, { status: 'canceled' }, t.me);
    tools.update([{ op: 'add_task', milestone: 'refunds', task: { id: 'docs', title: 'Docs' } }]);
    t.work.approve(plan.id);
    expect(t.board.need(auth.id).brief.goal).toBe('Rewritten on the board.');
    expect(t.board.need(retries.id).status).toBe('canceled');
  });

  it('an approval that fails partway keeps what it made: trying again makes nothing twice', () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    const relate = t.board.relate.bind(t.board);
    let fail = true;
    t.board.relate = ((...a: Parameters<typeof relate>) => {
      if (fail) throw new Error('disk full');
      return relate(...a);
    }) as typeof relate;
    expect(() => t.work.approve(plan.id)).toThrow('disk full');
    const made = t.store.getState().board.issues.length;
    expect(made).toBe(5);
    fail = false;
    t.work.approve(plan.id);
    expect(t.store.getState().board.issues.filter((i) => i.plan)).toHaveLength(5);
    // And its epics once: the plan's and its 2 milestones'.
    expect(t.store.getState().board.issues).toHaveLength(8);
  });

  it('Claude can’t start tasks on a step-by-step or paused plan; you can', async () => {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, t.claude);
    const tools = t.work.forRun('ws:main', 'p-me')!.tools!;
    tools.write(BODY);
    t.work.approve(plan.id);
    await expect(tools.start('auth')).rejects.toThrow(/step by step/);
    expect(await t.work.startTask(plan.id, 'auth')).toContain('Started');
  });

  it('a message to a task’s Claude that the chat-links guard refuses is not sent, and the plan’s agent reads why', async () => {
    const t = setup({ sendOn: () => ({ refused: 'hop_limit: too many agents in a row passed this on. Stop sending and end your turn.' }) });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick(5);
    const before = t.asked.length;
    const tools = t.work.forRun('ws:main', 'p-me', () => ({ chainId: 'c-7', hop: 4 }))!.tools!;
    expect(() => tools.message('auth', 'Use signed cookies', 'steer')).toThrow(/^Not sent to [A-Z]+-\d+: hop_limit: too many agents in a row/);
    expect(t.asked.length).toBe(before);
  });
});

describe('milestones run side by side unless one builds on another', () => {
  /** Two milestones that share nothing, and one that builds on the first. */
  const SIDE: BodyInput = {
    title: 'Polish',
    goal: '',
    milestones: [
      { id: 'channels', title: 'Channels', criteria: ['@ works'], tasks: [{ id: 'mentions', title: 'Mentions' }] },
      { id: 'pilot', title: 'Parallel milestones', criteria: ['both open'], tasks: [{ id: 'runner', title: 'Runner' }] },
      { id: 'header', title: 'Plan header', criteria: ['drawn'], dependsOn: ['pilot'], tasks: [{ id: 'canvas', title: 'Canvas' }] },
    ],
  };

  async function running(body: BodyInput, autonomy: 'step' | 'gated' | 'autopilot' = 'gated', maxParallel = 3) {
    const t = setup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.plans.setMaxParallel(plan.id, maxParallel, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(body);
    t.work.approve(plan.id);
    await tick(5);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    return { ...t, plan, issue, view };
  }

  it('infers dependencies from blocked_by into other milestones; none without such links', () => {
    const body = normalizeBody(BODY);
    expect(milestoneDeps(body, body.milestones[1]!)).toEqual(['safe']);
    expect(milestoneDeps(body, body.milestones[0]!)).toEqual([]);
    const side = normalizeBody(SIDE);
    expect(side.milestones.map((m) => milestoneDeps(side, m))).toEqual([[], [], ['pilot']]);
    // Said outright, it wins over what blockers would say ([]: alongside from the start).
    const said = normalizeBody({ ...BODY, milestones: [BODY.milestones[0]!, { ...BODY.milestones[1]!, dependsOn: [] }] });
    expect(milestoneDeps(said, said.milestones[1]!)).toEqual([]);
  });

  it('two independent milestones both open and start; a dependent one waits in the Backlog', async () => {
    const t = await running(SIDE);
    expect(t.view().open.map((m) => m.milestone.id)).toEqual(['channels', 'pilot']);
    expect(t.issue('Mentions').status).toBe('in_progress');
    expect(t.issue('Runner').status).toBe('in_progress');
    expect(t.issue('Canvas').status).toBe('backlog');
    expect(t.view().milestones[2]).toMatchObject({ state: 'later', dependsOn: ['pilot'] });
    expect(t.view().milestones[2]!.tasks[0]).toMatchObject({ state: 'later', why: 'Starts after “Parallel milestones”' });
  });
});

describe('a task that builds on several unfinished tasks starts from their combined work', () => {
  /** Three tasks side by side; one builds on two of them, one on all three. */
  const STACK: BodyInput = {
    title: 'Stack',
    goal: '',
    milestones: [
      {
        id: 'm',
        title: 'Everything',
        criteria: ['works'],
        tasks: [
          { id: 'a', title: 'A' },
          { id: 'b', title: 'B' },
          { id: 'c', title: 'C' },
          { id: 'two', title: 'Two', blockedBy: ['a', 'b'] },
          { id: 'three', title: 'Three', blockedBy: ['a', 'b', 'c'] },
        ],
      },
    ],
  };

  async function running(combine: (key: string, branches: readonly string[]) => CombineResult) {
    const calls: Array<{ key: string; branches: readonly string[] }> = [];
    const t = setup({
      workers: 'task',
      combine: async (_p, key, branches) => {
        calls.push({ key, branches });
        return combine(key, branches);
      },
    });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'gated' }, t.claude);
    t.plans.setMaxParallel(plan.id, 5, t.me);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(STACK);
    t.work.approve(plan.id);
    await tick(5);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    const task = (id: string) => view().milestones[0]!.tasks.find((x) => x.task.id === id)!;
    const review = async (...titles: string[]) => {
      for (const title of titles) t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
      await tick(10);
    };
    return { ...t, plan, issue, view, task, review, calls };
  }
  const ok = (key: string): CombineResult => ({ ok: true, branch: `klaud/${key.toLowerCase()}-base` });

  it('2 and 3 unmerged dependencies: each starts from a combined base, never “merge one first”', async () => {
    const t = await running(ok);
    await t.review('A', 'B');
    const [a, b, c] = ['A', 'B', 'C'].map((x) => t.issue(x));
    expect(t.calls[0]).toEqual({ key: t.issue('Two').key, branches: [a!.branch, b!.branch] });
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Two').key.toLowerCase()}-base`, quiet: true });
    expect(t.issue('Two').status).toBe('in_progress');
    await t.review('C');
    expect(t.calls[1]).toEqual({ key: t.issue('Three').key, branches: [a!.branch, b!.branch, c!.branch] });
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Three').key.toLowerCase()}-base` });
    expect(t.plans.need(t.plan.id).combining).toBeUndefined();
    expect(JSON.stringify(t.view())).not.toMatch(/merge one first/);
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text).join('\n')).toContain(`combining ${a!.key} and ${b!.key} for ${t.issue('Two').key}`);
  });

  it('a conflict goes to the head Claude as a fix-up there; after its run it’s tried again and starts', async () => {
    let fixed = false;
    const t = await running((key) => (fixed ? ok(key) : { ok: false, branch: `klaud/${key.toLowerCase()}-base`, dir: '/tmp/.bases/p/two-base', merging: 'klaud/b', files: ['shared.txt'] }));
    const before = t.made.length;
    await t.review('A', 'B');
    expect(t.made).toHaveLength(before);
    expect(t.task('two')).toMatchObject({ state: 'running', step: `Combining ${t.issue('A').key} and ${t.issue('B').key}: the agent is fixing a conflict in shared.txt` });
    const fixup = t.asked.filter((a) => a.channel === 'ws:main' && a.prompt.includes('/tmp/.bases/p/two-base'));
    expect(fixup).toHaveLength(1);
    expect(fixup[0]!.prompt).toContain('shared.txt');
    expect(fixup[0]!.echo).toBe(false);
    // Nothing tries again while its run hasn't come and gone.
    await tick(10);
    expect(t.calls).toHaveLength(1);
    t.run('ws:main', 'started', 'fix-1');
    await tick(10);
    expect(t.calls).toHaveLength(1);
    fixed = true;
    t.run('ws:main', 'done', 'fix-1');
    await tick(10);
    expect(t.calls).toHaveLength(2);
    expect(t.made.at(-1)).toMatchObject({ base: `klaud/${t.issue('Two').key.toLowerCase()}-base` });
    expect(t.issue('Two').status).toBe('in_progress');
    expect(t.plans.need(t.plan.id).combining).toBeUndefined();
  });

  it('a conflict Claude can’t fix waits for you, saying where; Start (or fixing it) carries on', async () => {
    let fixed = false;
    const t = await running((key) => (fixed ? ok(key) : { ok: false, branch: 'b', dir: '/tmp/.bases/p/two-base', merging: 'klaud/b', files: ['shared.txt'] }));
    await t.review('A', 'B');
    for (const id of ['f1', 'f2']) {
      t.run('ws:main', 'started', id);
      await tick(10);
      t.run('ws:main', 'done', id);
      await tick(10);
    }
    expect(t.asked.filter((a) => a.prompt.includes('/tmp/.bases/p/two-base'))).toHaveLength(2);
    expect(t.task('two')).toMatchObject({ state: 'blocked' });
    expect(t.task('two').why).toBe(`Combining ${t.issue('A').key} and ${t.issue('B').key}: fix the conflict in shared.txt (in /tmp/.bases/p/two-base): it starts once no markers are left`);
    expect(t.view().active.map((x) => x.task.id)).not.toContain('two');
    fixed = true;
    expect(await t.work.startTask(t.plan.id, 'two')).toContain('Started');
    expect(t.issue('Two').status).toBe('in_progress');
  });
});

describe('the plan’s branch: tasks start from it, milestones merge into it, one PR at the end', () => {
  /** A fake of git and GitHub: what was asked, and what it answers. */
  function fakeGit() {
    const log = { published: [] as string[], mainPushed: [] as string[], pushed: [] as string[], ensured: [] as string[], merged: [] as Array<{ into: string; branches: readonly string[] }>, retired: [] as Array<{ ws: string; branch?: string }>, readied: [] as number[] };
    const existing = new Set<string>();
    const inMain = new Set<string>();
    const deleted = new Set<string>();
    let pr: PlanPr | undefined;
    let conflict: ((branches: readonly string[]) => CombineResult | undefined) | undefined;
    let mergeError: string | undefined;
    let held: Promise<void> | undefined;
    const git: PlanGit = {
      ensureBranch: async (_p, b) => {
        log.ensured.push(b);
        const made = !existing.has(b);
        existing.add(b);
        return { made };
      },
      mergeInto: async (_p, into, branches) => {
        log.merged.push({ into, branches });
        await held;
        return conflict?.(branches) ?? { ok: true, branch: into };
      },
      inMain: async (_p, b) => inMain.has(b),
      retire: async (_p, ws, branch) => void log.retired.push({ ws: ws ?? '', ...(branch ? { branch } : {}) }),
      findPr: async () => pr,
      openPr: async (_p, _branch, title) => (pr = { number: 7, url: 'https://github.com/bob/api/pull/7', state: 'OPEN', title, draft: false, checks: 'pending' }),
      push: async (_p, b) => void log.pushed.push(b),
      mainRef: async () => 'origin/main',
      mergePr: async (_p, _n, opts) => {
        if (mergeError) throw new Error(mergeError);
        pr = opts?.auto ? { ...pr!, autoMerge: true } : { ...pr!, state: 'MERGED' };
      },
      markReady: async (_p, n) => {
        log.readied.push(n);
        pr = { ...pr!, draft: false };
      },
      mergeLocal: async () => ({ ok: true }),
      notIn: async (_p, _into, branches) => branches.filter((b) => !deleted.has(b) && !log.merged.some((m) => m.branches.includes(b))),
      gone: async (_p, branches) => branches.filter((b) => deleted.has(b)),
      publish: async (_p, b) => {
        log.published.push(b);
        return { url: 'https://cnb.cool/bob/api' };
      },
      pushMain: async () => {
        log.mainPushed.push('main');
        return 'main';
      },
    };
    return { git, log, existing, inMain, deleted, setPr: (p: PlanPr | undefined) => (pr = p), setConflict: (c: typeof conflict) => (conflict = c), failMerge: (why: string | undefined) => (mergeError = why), holdMerges };
    /** Merges wait until the returned call lets them finish. */
    function holdMerges(): () => void {
      let finish = (): void => undefined;
      held = new Promise((r) => (finish = r));
      return () => {
        held = undefined;
        finish();
      };
    }
  }

  async function running(autonomy: 'gated' | 'autopilot' = 'gated', body: BodyInput = BODY) {
    const g = fakeGit();
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(body);
    t.work.approve(plan.id);
    // Its branch is made, then the milestone's Claude starts from it.
    for (let n = 0; n < 100 && t.made.length < 1; n++) await tick(5);
    await tick(10);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    /** Every task of the first milestone finished, and it passed. */
    const passSafe = async () => {
      for (const title of ['Auth on payment routes', 'Idempotent webhooks']) t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.board.update(issue('Receipts once').id, { status: 'in_review' }, t.claude);
      await tick(10);
      t.work.pass(plan.id, 'safe');
      await settle();
    };
    /** Until nothing is merging any more (or a conflict waits). */
    const settle = async () => {
      await tick(10);
      for (let n = 0; n < 100 && Object.values(t.plans.need(plan.id).merging ?? {}).some((m) => !m.conflict); n++) await tick(5);
      await tick(10);
    };
    return { ...t, ...g, plan, issue, view, passSafe, settle };
  }

  it('approval makes plan/<slug> from main, stored on the plan; every task starts from it', async () => {
    const t = await running();
    expect(t.log.ensured).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).branch).toBe('plan/payments');
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('made the plan’s branch plan/payments from main');
    expect(t.made.map((m) => m.base)).toEqual(['plan/payments']);
  });

  it('passing a milestone merges its task branches into the plan branch: tasks Merged into Plan, worktrees removed, no PR', async () => {
    const t = await running();
    await t.passSafe();
    const keys = ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].map((x) => t.issue(x));
    // One Claude, one branch: merged once, its worktree retired once.
    expect(new Set(keys.map((i) => i.branch)).size).toBe(1);
    expect(t.log.merged).toEqual([{ into: 'plan/payments', branches: [keys[0]!.branch] }]);
    for (const i of keys) {
      const now = t.issue(i.title);
      expect(now.status).toBe('in_plan');
      expect(now.activity.map((a) => a.text)).toContain('merged into plan/payments: “Safe payments” passed');
    }
    expect(t.log.retired).toEqual([{ ws: keys[0]!.worktrees.at(-1), branch: keys[0]!.branch }]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).along?.api?.pr).toBeUndefined();
    expect(t.view().milestones[0]!.tasks.map((x) => x.state)).toEqual(['planned', 'planned', 'planned']);
  });

  it('a closed plan opens, merges and finishes nothing new, and its chat’s agent hears nothing of it', async () => {
    const t = await running();
    await t.passSafe();
    t.store.dispatch({ type: 'projects', projects: t.store.getState().projects.map((p) => (p.id === 'api' ? { ...p, scripts: { planDone: { do: 'agent', prompt: 'Move the Jira epic to QA' } } } : p)) });
    t.plans.close(t.plan.id, t.me);
    const before = { ...t.log, merged: t.log.merged.length, asked: t.asked.length };
    await expect(t.work.openPr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergePr(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.mergeLocal(t.plan.id)).rejects.toThrow(/closed/);
    await expect(t.work.bringInMain(t.plan.id)).rejects.toThrow(/closed/);
    expect(() => t.work.finish(t.plan.id)).toThrow(/closed/);
    expect(() => t.work.tidyUp(t.plan.id, true)).toThrow(/closed/);
    expect(() => t.work.sendBack(t.plan.id, 'refunds', 'Not yet')).toThrow(/closed/);
    expect(() => t.work.resumeTask(t.plan.id, 'refund-api')).toThrow(/closed/);
    expect(() => t.work.setRoleAgent(t.plan.id, 'planner', null)).toThrow(/closed/);
    expect(() => t.work.setWorkAgent(t.plan.id, null)).toThrow(/closed/);
    await expect(t.work.pilot.startForAgent(t.plan.id, 'receipts', t.claude)).rejects.toThrow(/closed.*Don’t call plan_start_task/);
    expect(t.log.merged).toHaveLength(before.merged);
    expect(t.asked).toHaveLength(before.asked);
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
  });

  it('a milestone with a task still being worked on isn’t merged: the pass says why, and nothing is retired', async () => {
    const t = await running();
    for (const title of ['Idempotent webhooks', 'Receipts once']) t.board.update(t.issue(title).id, { status: 'in_review' }, t.claude);
    await tick(10);
    // “Auth on payment routes” has started (its worktree is there) but isn't finished.
    const open = t.issue('Auth on payment routes');
    expect(open).toMatchObject({ status: 'in_progress', worktrees: [expect.any(String)] });
    expect(() => t.work.pass(t.plan.id, 'safe')).toThrow(`“Safe payments” can’t be merged yet: ${open.key} is`);
    await t.settle();
    expect(t.log.merged).toEqual([]);
    expect(t.log.retired).toEqual([]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeUndefined();
    // Finished: now it merges, and only In Review tasks are retired.
    t.board.update(open.id, { status: 'in_review' }, t.claude);
    await tick(10);
    t.work.pass(t.plan.id, 'safe');
    await t.settle();
    expect(t.log.retired).toHaveLength(1);
  });

  it('on an origin that isn’t GitHub: a passed milestone pushes the plan’s branch (its merge request page kept), and Merge into Main pushes main', async () => {
    const t = await running();
    await t.passSafe();
    await waitFor(() => t.log.published.length > 0);
    expect(t.log.published).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).along?.api?.published?.url).toBe('https://cnb.cool/bob/api');
    await t.work.mergeLocal(t.plan.id);
    expect(t.log.mainPushed).toEqual(['main']);
  });

  it('a task branch deleted outside Beluga doesn’t stop the milestone: nothing merged, it passes, and the plan says so', async () => {
    const t = await running();
    const keys = ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].map((x) => t.issue(x));
    const branch = keys.find((i) => i.branch)!.branch!;
    t.deleted.add(branch);
    await t.passSafe();
    expect(t.log.merged).toEqual([]);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).runs.safe?.mergeFailed).toBeUndefined();
    for (const i of keys) expect(t.issue(i.title).status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).activity.some((e) => e.kind === 'problem' && e.text.includes(branch))).toBe(true);
  });

  it('tidy up answered No: nothing is merged or cleared away, and it isn’t offered again', async () => {
    const g = fakeGit();
    g.existing.add('plan/payments');
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].forEach((title, n) => {
      t.board.linkWorktree(issue(title).id, `old${n}`, { branch: `klaud/old-${n}` }, t.claude);
      t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
    });
    t.plans.pass(plan.id, 'safe', t.me);
    for (let n = 0; n < 100 && !t.plans.need(plan.id).branch; n++) await tick(5);
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    expect(tidyOffer(view())).toHaveLength(3);
    t.work.tidyUp(plan.id, false);
    await tick(20);
    expect(tidyOffer(view())).toEqual([]);
    expect(g.log.merged).toEqual([]);
    expect(g.log.retired).toEqual([]);
    expect(issue('Idempotent webhooks').status).toBe('in_review');
  });

  it('a conflict goes to the head Claude as a fix-up; the plan says so and the milestone stays open until it’s merged', async () => {
    const t = await running();
    let fixed = false;
    t.setConflict((branches) => (fixed ? undefined : { ok: false, branch: 'plan/payments', dir: '/tmp/.bases/p/plan-payments', merging: branches[0]!, files: ['src/webhooks.ts'] }));
    await t.passSafe();
    // The milestone's one branch (all its tasks') is named.
    const key = t.issue('Idempotent webhooks').branch;
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeUndefined();
    expect(t.view().next).toMatchObject({ kind: 'merging', text: `Fixing a merge conflict in ${key}` });
    expect(t.view().milestones[0]!.state).toBe('merging');
    expect(t.issue('Auth on payment routes').status).toBe('in_review');
    const fixup = t.asked.filter((a) => a.channel === 'ws:main' && a.prompt.includes('/tmp/.bases/p/plan-payments'));
    expect(fixup).toHaveLength(1);
    expect(fixup[0]!.prompt).toContain('src/webhooks.ts');
    expect(t.issue('Refund endpoint').status).not.toBe('in_progress');
    // Tried again once the head Claude's run came and went.
    t.run('ws:main', 'started', 'fix-1');
    await tick(10);
    expect(t.log.merged).toHaveLength(1);
    fixed = true;
    t.run('ws:main', 'done', 'fix-1');
    await t.settle();
    expect(t.log.merged).toHaveLength(2);
    expect(t.plans.need(t.plan.id).runs.safe?.passedAt).toBeDefined();
    expect(t.plans.need(t.plan.id).merging).toBeUndefined();
    expect(t.issue('Idempotent webhooks').status).toBe('in_plan');
  });

  it('the last milestone passing offers Open PR; the PR merging moves every Merged into Plan task to Done at once', async () => {
    const t = await running();
    await t.passSafe();
    t.board.update(t.issue('Refund endpoint').id, { status: 'in_review' }, t.claude);
    t.board.update(t.issue('Live keys').id, { status: 'canceled' }, t.me);
    await tick(10);
    t.work.pass(t.plan.id, 'refunds');
    await t.settle();
    expect(t.plans.need(t.plan.id).status).toBe('done');
    expect(t.view().next).toMatchObject({ kind: 'ship', branch: 'plan/payments' });
    await t.work.openPr(t.plan.id);
    expect(t.view().next).toMatchObject({ kind: 'ship', branch: 'plan/payments' });
    expect(t.plans.need(t.plan.id).along?.api?.pr).toMatchObject({ number: 7, state: 'OPEN' });
    expect(t.issue('Refund endpoint').status).toBe('in_plan');
    t.setPr({ ...t.plans.need(t.plan.id).along?.api?.pr!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    for (const title of ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once', 'Refund endpoint']) {
      expect(t.issue(title).status).toBe('done');
      expect(t.issue(title).activity.map((a) => a.text)).toContain('merged into main via #7');
    }
    expect(t.issue('Live keys').status).toBe('canceled');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
    expect(t.view().next.kind).toBe('done');
  });

  it('work merged into the plan after it reached main goes to main again, in a new PR; the merged one ships none of it', async () => {
    const t = await running();
    await t.passSafe();
    t.board.update(t.issue('Refund endpoint').id, { status: 'in_review' }, t.claude);
    t.board.update(t.issue('Live keys').id, { status: 'canceled' }, t.me);
    await tick(10);
    t.work.pass(t.plan.id, 'refunds');
    await t.settle();
    await t.work.openPr(t.plan.id);
    t.setPr({ ...t.plans.need(t.plan.id).along?.api?.pr!, state: 'MERGED' });
    await t.work.pilot.pollPrs();
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 7 });
    // Later work merged into the plan's branch (a milestone added and passed since): here, a fix to the refund endpoint.
    t.board.planMoved(t.issue('Refund endpoint').id, 'in_plan', 'merged into plan/payments');
    t.work.pilot.tick();
    expect(t.plans.need(t.plan.id)).toMatchObject({ shippedBefore: [7] });
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    expect(t.plans.need(t.plan.id).along?.api?.pr).toBeUndefined();
    expect(t.view().next).toMatchObject({ kind: 'ship', branch: 'plan/payments' });
    // GitHub still finds the branch's merged #7: that ships nothing.
    await t.work.pilot.pollPrs();
    expect(t.issue('Refund endpoint').status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    // Its new PR merging does.
    t.setPr({ number: 8, url: 'https://github.com/bob/api/pull/8', state: 'MERGED', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Refund endpoint').status).toBe('done');
    expect(t.issue('Refund endpoint').activity.map((a) => a.text)).toContain('merged into main via #8');
    expect(t.plans.need(t.plan.id).shipped).toMatchObject({ how: 'pr', number: 8 });
  });

  it('a PR that conflicts with main: Resolve Conflicts merges main into the plan’s branch, a conflict goes to the plan’s Claude, then it’s pushed', async () => {
    const t = await running();
    await t.passSafe();
    await t.work.openPr(t.plan.id);
    let fixed = false;
    t.setConflict((branches) => (fixed || branches[0] !== 'origin/main' ? undefined : { ok: false, branch: 'plan/payments', dir: '/tmp/.bases/p/plan-payments', merging: 'origin/main', files: ['src/pay.ts'] }));
    t.log.pushed.length = 0;
    await t.work.bringInMain(t.plan.id);
    expect(t.plans.need(t.plan.id).along?.api?.mainMerge).toMatchObject({ main: 'origin/main', conflict: { files: ['src/pay.ts'] } });
    expect(t.asked.at(-1)?.prompt).toContain('merging origin/main into the plan\'s branch plan/payments');
    expect(t.log.pushed).toEqual([]);
    fixed = true;
    await t.work.bringInMain(t.plan.id);
    expect(t.plans.need(t.plan.id).along?.api?.mainMerge).toBeUndefined();
    expect(t.log.pushed).toEqual(['plan/payments']);
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('merged origin/main into plan/payments');
  });

  it('a PR closed without merging leaves its tasks Merged into Plan and says so on the plan', async () => {
    const t = await running();
    await t.passSafe();
    t.setPr({ number: 9, url: 'https://github.com/bob/api/pull/9', state: 'OPEN', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    t.setPr({ number: 9, url: 'https://github.com/bob/api/pull/9', state: 'CLOSED', title: 'Payments', draft: false, checks: 'none' });
    await t.work.pilot.pollPrs();
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
    expect(t.plans.need(t.plan.id).activity.map((e) => e.text)).toContain('pull request #9 was closed without merging: its tasks stay merged into the plan');
  });

  it('the project’s own last step (beluga.json planDone): tasks move to its status, or its agent is asked; nothing is merged', async () => {
    const t = await running();
    await t.passSafe();
    const planDone = (step: PlanDone): void => t.store.dispatch({ type: 'projects', projects: t.store.getState().projects.map((p) => (p.id === 'api' ? { ...p, scripts: { planDone: step } } : p)) });
    // Opening a PR or merging here is their own step.
    expect(() => t.work.finish(t.plan.id)).toThrow(/pull request or merge/);
    planDone({ do: 'agent', prompt: 'Move the Jira epic to QA' });
    const before = t.asked.length;
    t.work.finish(t.plan.id);
    expect(t.asked.slice(before)).toEqual([expect.objectContaining({ channel: t.plans.need(t.plan.id).home, prompt: expect.stringContaining('Move the Jira epic to QA') })]);
    expect(t.issue('Auth on payment routes').status).toBe('in_plan');
    // It ran: the agent isn't asked again until something else happens on the plan.
    expect(() => t.work.finish(t.plan.id)).toThrow(/ran already/);
    expect(t.asked.length).toBe(before + 1);
    t.plans.note(t.plan.id, 'note', 'something else', { kind: 'beluga' });
    planDone({ do: 'status', status: 'in_review' });
    t.work.finish(t.plan.id);
    expect(t.issue('Auth on payment routes').status).toBe('in_review');
    expect(() => t.work.finish(t.plan.id)).toThrow(/ran already/);
    // Nothing left in the plan to move (a first click too): it still runs, and says so.
    t.plans.note(t.plan.id, 'note', 'something else', { kind: 'beluga' });
    t.work.finish(t.plan.id);
    expect(t.plans.need(t.plan.id).activity.at(-1)?.text).toMatch(/no task was left/);
    expect(t.plans.need(t.plan.id).shipped).toBeUndefined();
  });

  it('a plan adopting a branch offers to tidy up, and only on Yes: a passed milestone still in review is merged (not passed again); tasks in main go to Done', async () => {
    const g = fakeGit();
    // Made by hand, before Klaud had plan branches.
    g.existing.add('plan/payments');
    const t = setup({ git: g.git });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    // What the plan looked like before (synchronously, before the pilot's first look).
    const issue = (title: string) => t.store.getState().board.issues.find((i) => i.title === title)!;
    ['Auth on payment routes', 'Idempotent webhooks', 'Receipts once'].forEach((title, n) => {
      t.board.linkWorktree(issue(title).id, `old${n}`, { branch: `klaud/old-${n}` }, t.claude);
      t.board.update(issue(title).id, { status: 'in_review' }, t.claude);
    });
    g.inMain.add('klaud/old-0');
    t.plans.pass(plan.id, 'safe', t.me);
    const passes = t.plans.need(plan.id).activity.filter((e) => e.kind === 'passed').length;
    for (let n = 0; n < 100 && !t.plans.need(plan.id).branch; n++) await tick(5);
    await tick(20);
    // Never by itself (nor after a restart): offered, with the list, until you say Yes.
    expect(g.log.merged).toEqual([]);
    expect(g.log.retired).toEqual([]);
    const view = () => planView(t.plans.need(plan.id), t.store.getState().board);
    expect(tidyOffer(view()).map((x) => x.issue!.title)).toEqual(['Auth on payment routes', 'Idempotent webhooks', 'Receipts once']);
    t.work.tidyUp(plan.id, true);
    for (let n = 0; n < 100 && t.plans.need(plan.id).merging && Object.keys(t.plans.need(plan.id).merging!).length; n++) await tick(5);
    await tick(10);
    expect(tidyOffer(view())).toEqual([]);
    expect(g.log.ensured).toEqual(['plan/payments']);
    expect(g.log.merged).toEqual([{ into: 'plan/payments', branches: ['klaud/old-1', 'klaud/old-2'] }]);
    expect(issue('Auth on payment routes').status).toBe('done');
    expect(issue('Idempotent webhooks').status).toBe('in_plan');
    expect(issue('Receipts once').status).toBe('in_plan');
    expect(t.plans.need(plan.id).caughtUp).toBe(true);
    expect(t.plans.need(plan.id).activity.filter((e) => e.kind === 'passed' && e.text.startsWith('passed')).length).toBe(passes);
    // Once: nothing is merged again.
    t.work.pilot.schedule();
    await tick(20);
    expect(g.log.merged).toHaveLength(1);
  });
});

describe('soak: a long plan on Autopilot reaches the end by itself, with Claudes that misbehave (BLG-473)', () => {
  // Five milestones, two side by side at the start, each with two or three tasks.
  const LONG: BodyInput = {
    title: 'Long run',
    goal: 'Ship it all',
    milestones: [
      { id: 'a', title: 'A', criteria: ['A works'], dependsOn: [], tasks: [{ id: 'a1', title: 'A one' }, { id: 'a2', title: 'A two', blockedBy: ['a1'] }] },
      { id: 'b', title: 'B', criteria: ['B works'], dependsOn: [], tasks: [{ id: 'b1', title: 'B one' }, { id: 'b2', title: 'B two' }] },
      { id: 'c', title: 'C', criteria: ['C works'], dependsOn: ['a'], tasks: [{ id: 'c1', title: 'C one' }, { id: 'c2', title: 'C two' }, { id: 'c3', title: 'C three', blockedBy: ['c1'] }] },
      { id: 'd', title: 'D', criteria: ['D works'], dependsOn: ['b', 'c'], tasks: [{ id: 'd1', title: 'D one' }, { id: 'd2', title: 'D two' }] },
      { id: 'e', title: 'E', criteria: ['E works'], dependsOn: ['d'], tasks: [{ id: 'e1', title: 'E one' }, { id: 'e2', title: 'E two' }] },
    ],
  } as BodyInput;

  it('Claudes that stop after one task or never answer, checks without a verdict, and a restart: it still gets there, never left to you', async () => {
    // A minute passes between looks; a milestone quiet for three is moved along.
    let clock = 1_000_000;
    const t = setup({ rescueMs: 3 * 60_000, now: () => clock });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(LONG);
    let work = t.work;
    work.approve(plan.id);
    await tick(5);

    const sentTo = new Map<string, number>();
    // C's Claude never answers; D's checker never records a verdict.
    const deaf = new Set(['c']);
    const deafChecker = new Set(['d']);
    const checksOf = new Map<string, number>();
    let seen = 0;
    /** The fake Claudes answer what Beluga asked since they last looked, badly the first time. */
    const answer = (): void => {
      for (; seen < t.asked.length; seen++) {
        const { prompt, channel } = t.asked[seen]!;
        const now = t.plans.need(plan.id);
        const milestoneOf = Object.entries(now.runs).find(([, r]) => r?.agent && `ws:${r.agent.worktree}` === channel)?.[0];
        const checking = Object.entries(now.runs).find(([, r]) => r?.checker && `ws:${r.checker}` === channel)?.[0];
        const finish = (id: string, all: boolean): void => {
          const tasks = now.body!.milestones.find((m) => m.id === id)!.tasks.map((x) => t.board.need(x.issueId!)).filter((i) => i.status !== 'in_review' && i.status !== 'done' && i.status !== 'canceled');
          for (const i of all ? tasks : tasks.slice(0, 1)) t.board.update(i.id, { status: 'in_review' }, t.claude);
        };
        if (milestoneOf && deaf.has(milestoneOf)) {
          // This milestone's Claude never answers.
        } else if (milestoneOf) {
          // A milestone's Claude: the first time it does one task and stops; after that, all of them.
          const n = (sentTo.get(milestoneOf) ?? 0) + 1;
          sentTo.set(milestoneOf, n);
          finish(milestoneOf, n > 1);
        } else if (checking) {
          // A checker: its first turn ends without a verdict; the next one passes it.
          const n = (checksOf.get(checking) ?? 0) + 1;
          checksOf.set(checking, n);
          if (n > 1 && !deafChecker.has(checking)) work.forRun(channel, 'p-me')!.tools!.gate(checking, 'pass', 'Checked: works.');
        } else if (channel === 'ws:main' && prompt.includes('The plan has gone quiet')) {
          // The head Claude, asked to decide: it does what's stuck itself (the work, or the check).
          const about = prompt.split('\n')[0]!;
          for (const m of now.body!.milestones) {
            if (!about.includes(`“${m.title}”`)) continue;
            if (about.includes('the check of')) work.forRun('ws:main', 'p-me')!.tools!.gate(m.id, 'pass', 'Checked it myself.');
            else finish(m.id, true);
          }
        }
      }
    };

    for (let i = 0; i < 600 && t.plans.need(plan.id).status !== 'done'; i++) {
      answer();
      // A restart partway: everything Beluga kept in memory is gone, the plan and the board stay.
      if (i === 40) {
        work.stop();
        work = new PlansWork({ store: t.store, plans: t.plans, board: t.boardWork, controller: t.controller, askClaude: (prompt, channel, echo) => `ask-${t.asked.push({ prompt, channel, echo })}`, intend: () => undefined, delayMs: 0, rescueMs: 3 * 60_000, now: () => clock });
      }
      clock += 60_000;
      work.pilot.tick();
      await tick(3);
    }
    work.stop();
    const done = t.plans.need(plan.id);
    expect(done.status).toBe('done');
    expect(Object.values(done.runs).every((r) => r?.passedAt)).toBe(true);
    // It had to be moved along, and was never left to you.
    expect(done.activity.some((a) => a.text.includes(' went quiet: '))).toBe(true);
    expect(done.activity.some((a) => a.text.startsWith('Stuck:'))).toBe(false);
    expect(Object.values(done.rescue ?? {}).some((r) => r.yours)).toBe(false);
    // Every rung was needed somewhere: sent on, woken, started over, asked again, a fresh checker, the head Claude.
    const said = done.activity.map((a) => a.text).join('\n');
    for (const rung of ['sent the Claude doing', 'woke BOB-', 'started it again', 'asked for the check of', 'to a fresh checker', 'asked the plan’s Claude to decide']) expect(said).toContain(rung);
    // Its epics followed it: every milestone's is In Review (merged into the plan with no branch here, then done once shipped).
    for (const id of Object.values(done.epics!.milestones)) expect(['in_review', 'in_plan', 'done']).toContain(t.board.need(id).status);
  });
});

describe('a quiet check is a stall like any other, and a person’s decision settles it (BLG-1598)', () => {
  const ONE: BodyInput = {
    title: 'One check',
    goal: 'Check it',
    milestones: [{ id: 'a', title: 'A', criteria: ['A works'], dependsOn: [], tasks: [{ id: 'a1', title: 'A one' }, { id: 'a2', title: 'Try A on the real device', assignee: 'me', blockedBy: ['a1'] }] }],
  } as BodyInput;

  /** A plan whose one milestone waits on its decision task; every look a minute later on the clock. */
  async function waiting() {
    let clock = 1_000_000;
    const t = setup({ rescueMs: 3 * 60_000, now: () => clock });
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, t.claude);
    t.work.forRun('ws:main', 'p-me')!.tools!.write(ONE);
    t.work.approve(plan.id);
    await tick(5);
    const [a1, a2] = t.plans.need(plan.id).body!.milestones[0]!.tasks;
    t.board.update(a1!.issueId!, { status: 'in_review' }, t.claude);
    const minutes = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i++) {
        clock += 60_000;
        t.work.pilot.tick();
        await tick(3);
      }
    };
    const said = (): string[] => t.plans.need(plan.id).activity.map((e) => e.text);
    return { t, plan, a2: a2!, minutes, said };
  }

  it('waiting on your decision holds the ladder; once answered, a check nobody runs is asked again, then a fresh checker, then the head agent', async () => {
    const { t, plan, a2, minutes, said } = await waiting();
    await minutes(10);
    // Yours to answer: nothing goes quiet, nothing is moved along.
    expect(said().some((x) => x.includes('went quiet'))).toBe(false);
    expect(t.plans.need(plan.id).rescue?.['a']).toBeUndefined();

    // You answer it: the milestone is checked, and nothing of the check runs.
    const issue = t.board.need(a2.issueId!);
    t.plans.note(plan.id, 'finished', `${issue.key} decided: All six passed`, t.me);
    t.board.update(issue.id, { status: 'done' }, t.me);
    await minutes(1);
    const first = t.plans.need(plan.id).runs['a']?.checker;
    expect(first).toBeDefined();
    expect(t.plans.need(plan.id).runs['a']?.checkAsked).toBeDefined();

    await minutes(16);
    const text = said();
    const again = text.findIndex((x) => x.includes('asked for the check of “A” again'));
    const fresh = text.findIndex((x) => x.includes('gave the check of “A” to a fresh checker'));
    const head = text.findIndex((x) => x.includes('asked the plan’s Claude to decide'));
    expect(again).toBeGreaterThan(-1);
    expect(fresh).toBeGreaterThan(again);
    expect(head).toBeGreaterThan(fresh);
    expect(t.archived).toContain(first);
    expect(t.plans.need(plan.id).runs['a']?.checker).not.toBe(first);
    expect(t.asked.some((a) => a.channel === 'ws:main' && a.prompt.includes('The plan has gone quiet'))).toBe(true);
    // Past the head agent it's yours, said once in its conversation.
    expect(t.plans.need(plan.id).rescue?.['a']?.yours).toBe(true);
    t.work.stop();
  });
});
