import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { stepAgent } from '../src/core/sentinel/model.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { AgentRef } from '../src/protocol.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-497: tasks, plans and Sentinel's agent steps each pick the agent (and model) that does them. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' };

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree'): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `beluga/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function setup() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api', [ws('main', 'api', 'bob-api', 'chat')])] });
  const listeners: Array<(e: WorktreeEvent) => void> = [];
  const made: Array<{ name: string; agent?: AgentRef }> = [];
  let n = 0;
  const controller = {
    onWorktree: (l: (e: WorktreeEvent) => void) => {
      listeners.push(l);
      return () => undefined;
    },
    landsByDefault: () => false,
    newWorktree: async (projectId: string, name: string, o: { agent?: AgentRef } = {}) => {
      made.push({ name, ...(o.agent ? { agent: o.agent } : {}) });
      const w = ws(`w${++n}`, projectId, name);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      listeners.forEach((l) => l({ kind: 'created', ws: w }));
      return w;
    },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  return { store, board, work, controller, made };
}

describe('a task picks its agent (BLG-497)', () => {
  it('kept on the task, and its worktree runs it when the task starts', async () => {
    const t = setup();
    const task = t.board.create({ projectId: 'api', title: 'Port the parser', agent: CODEX }, t.work.me());
    expect(task.agent).toEqual(CODEX);
    await t.work.start(task.id, { claude: true });
    expect(t.made).toEqual([{ name: expect.any(String), agent: CODEX }]);
  });
});

const BODY: BodyInput = {
  title: 'Parser',
  goal: 'A faster parser.',
  milestones: [{ id: 'm1', title: 'Fast', criteria: ['fast'], tasks: [{ id: 'a', title: 'Lexer' }, { id: 'b', title: 'Grammar', blockedBy: ['a'] }] }],
};

function plansSetup(workers: 'milestone' | 'task') {
  const t = setup();
  const plans = new Plans({ store: t.store, dir: null });
  const work = new PlansWork({ store: t.store, plans, board: t.work, controller: t.controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, workers });
  return { ...t, plans, plansWork: work };
}

describe('a plan picks who works it (BLG-497)', () => {
  it('a milestone’s one worktree runs the plan’s agent', async () => {
    const t = plansSetup('milestone');
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot', agent: CODEX }, t.work.myClaude());
    expect(t.plans.need(plan.id).agent).toEqual(CODEX);
    t.plansWork.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.plansWork.approve(plan.id);
    await tick(10);
    expect(t.made).toEqual([{ name: expect.any(String), agent: CODEX }]);
  });

  it('task by task: a task’s own agent beats the plan’s; none, and the plan has none: your default', async () => {
    const t = plansSetup('task');
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot', agent: CODEX }, t.work.myClaude());
    t.plansWork.forRun('ws:main', 'p-me')!.tools!.write({ ...BODY, milestones: [{ ...BODY.milestones[0]!, tasks: [{ id: 'a', title: 'Lexer' }] }] });
    t.plansWork.approve(plan.id);
    await tick(10);
    expect(t.made).toEqual([{ name: expect.any(String), agent: CODEX }]);

    const u = plansSetup('task');
    const none = u.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, u.work.myClaude());
    u.plansWork.forRun('ws:main', 'p-me')!.tools!.write({ ...BODY, milestones: [{ ...BODY.milestones[0]!, tasks: [{ id: 'a', title: 'Lexer' }] }] });
    u.plansWork.approve(none.id);
    await tick(10);
    expect(u.made).toHaveLength(1);
    expect(u.made[0]!.agent).toBeUndefined();
  });
});

describe('Sentinel’s Ask Your Agent step picks its agent and model (BLG-497)', () => {
  it('stepAgent: none is your default; a runtime with its label and model; an older model-only step is Claude’s', () => {
    expect(stepAgent({})).toBeUndefined();
    expect(stepAgent({ runtime: 'codex', model: 'gpt-5.5' })).toEqual(CODEX);
    expect(stepAgent({ runtime: 'local' })).toEqual({ runtime: 'local', label: 'Local model' });
    expect(stepAgent({ model: 'opus' })).toEqual({ runtime: 'claude', label: 'Claude', model: 'opus' });
  });
});
