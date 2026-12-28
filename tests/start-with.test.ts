import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController, type WorktreeEvent } from '../src/core/workspace-controller.js';
import { API } from '../src/ipc/api.js';
import type { AgentRef } from '../src/protocol.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-506: Start with… everywhere work starts: the API takes the agent, the core starts with it. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' };
const LOCAL: AgentRef = { runtime: 'local', label: 'Local model', model: 'qwen3' };
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('the API takes who starts the work, as an additive, optional field', () => {
  it('companion.ask: a new worktree from the phone with its agent; a question or a message takes none', () => {
    const args = API['companion.ask'].args;
    const [a] = args.parse([{ target: { project: 'p', worktree: true, agent: CODEX }, text: 'Fix the login' }]);
    expect('project' in a.target && a.target.agent).toEqual(CODEX);
    expect(() => args.parse([{ target: { topic: 'conv:ws:w1', agent: CODEX }, text: 'hi' }])).toThrow();
  });
});

// ------------------------------------------------------------------ a plan's Start task

const ws = (id: string, projectId: string, name: string, kind: Workspace['kind'] = 'worktree'): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind, projectRoot: '/tmp/p', branch: `beluga/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
const project = (id: string, name: string, workspaces: Workspace[] = []): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces });

const BODY: BodyInput = {
  title: 'Parser',
  goal: 'A faster parser.',
  milestones: [{ id: 'm1', title: 'Fast', criteria: ['fast'], tasks: [{ id: 'a', title: 'Lexer' }] }],
};

function plansSetup(workers: 'milestone' | 'task') {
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
  const plans = new Plans({ store, dir: null });
  const plansWork = new PlansWork({ store, plans, board: work, controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, workers });
  /** A plan you run step by step (nothing starts by itself), approved. */
  const approved = (agent?: AgentRef) => {
    const plan = plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step', ...(agent ? { agent } : {}) }, work.myClaude());
    plansWork.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    plansWork.approve(plan.id);
    return plan;
  };
  return { made, plansWork, approved };
}

describe('a plan’s Start with… (plans.startTask with an agent)', () => {
  it('task by task: the agent you pick beats the plan’s, this start only', async () => {
    const t = plansSetup('task');
    const plan = t.approved(CODEX);
    await tick(10);
    expect(t.made).toEqual([]);
    expect(await t.plansWork.startTask(plan.id, 'a', LOCAL)).toMatch(/^Started [A-Z]+-\d+ “Lexer”/);
    expect(t.made).toEqual([{ name: expect.any(String), agent: LOCAL }]);
  });
});
