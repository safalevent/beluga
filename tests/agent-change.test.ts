import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController, WorktreeEvent } from '../src/core/workspace-controller.js';
import type { AgentRef } from '../src/protocol.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-498: a task's agent, and a plan's agent for its work, changed after they were made. */

const CODEX: AgentRef = { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' };
const LOCAL: AgentRef = { runtime: 'local', label: 'Local model', model: 'qwen3' };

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

describe('a task’s agent, changed (BLG-498)', () => {
  it('kept on the task with a line in its activity; null goes back to your default; the same pick changes nothing', () => {
    const t = setup();
    const task = t.board.create({ projectId: 'api', title: 'Port the parser' }, t.work.me());
    t.work.setAgent(task.id, CODEX);
    expect(t.board.need(task.id).agent).toEqual(CODEX);
    const lines = t.board.need(task.id).activity.length;
    t.work.setAgent(task.id, CODEX);
    expect(t.board.need(task.id).activity).toHaveLength(lines);
    t.work.setAgent(task.id, null);
    expect(t.board.need(task.id).agent).toBeUndefined();
    expect('agent' in t.board.need(task.id)).toBe(false);
  });

  it('a worktree already working it keeps its agent, and the answer says so', async () => {
    const t = setup();
    const task = t.board.create({ projectId: 'api', title: 'Lexer' }, t.work.me());
    await t.work.start(task.id, { claude: true });
    expect(t.made[0]!.agent).toBeUndefined();
    const said = t.work.setAgent(task.id, CODEX);
    expect(said).toMatch(/keeps the agent it started with/);
    expect(t.made).toHaveLength(1);
  });
});

const BODY: BodyInput = {
  title: 'Parser',
  goal: 'A faster parser.',
  milestones: [
    { id: 'm1', title: 'Fast', criteria: ['fast'], tasks: [{ id: 'a', title: 'Lexer' }] },
    { id: 'm2', title: 'Faster', criteria: ['faster'], dependsOn: ['m1'], tasks: [{ id: 'b', title: 'Grammar' }] },
  ],
};

function plansSetup() {
  const t = setup();
  const plans = new Plans({ store: t.store, dir: null });
  const work = new PlansWork({ store: t.store, plans, board: t.work, controller: t.controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, workers: 'milestone' });
  return { ...t, plans, plansWork: work };
}

describe('a plan’s agent for its work, changed (BLG-498)', () => {
  it('a milestone already at work keeps its agent, and the answer says so; null: your default', async () => {
    const t = plansSetup();
    const plan = t.plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'autopilot' }, t.work.myClaude());
    t.plansWork.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    t.plansWork.approve(plan.id);
    await tick(10);
    expect(t.made).toHaveLength(1);
    expect(t.made[0]!.agent).toBeUndefined();
    t.plansWork.setWorkAgent(plan.id, LOCAL);
    expect(t.made).toHaveLength(1);
    t.plansWork.setWorkAgent(plan.id, null);
    expect('agent' in t.plans.need(plan.id)).toBe(false);
  });

  /** A plan whose home is one chat record; `followAgent` moves it as manager.setAgent does (its effort, and its model unless the pick names one, cleared). */
  function followSetup(home = 'ws:c1', planAgent?: AgentRef) {
    const t = setup();
    const chats = new Map<string, { agent?: AgentRef; model?: string; effort?: string }>([['c1', {}]]);
    const followed: Array<[string, AgentRef | undefined]> = [];
    const controller = Object.assign(Object.create(t.controller as object), { manager: { find: (id: string) => chats.get(id) } }) as WorkspaceController;
    const plans = new Plans({ store: t.store, dir: null });
    const followAgent = (ch: string, a: AgentRef | undefined): void => {
      followed.push([ch, a]);
      const { model, ...ref } = a ?? ({} as Partial<AgentRef>);
      chats.set(ch.slice(3), a ? { agent: ref as AgentRef, ...(model ? { model } : {}) } : {});
    };
    const work = new PlansWork({ store: t.store, plans, board: t.work, controller, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0, followAgent });
    const plan = plans.create({ projectId: 'api', home, autonomy: 'step', ...(planAgent ? { agent: planAgent } : {}) }, t.work.myClaude());
    return { ...t, boardWork: t.work, controller, chats, followed, plans, work, plan, chat: () => chats.get('c1')! };
  }

  it('its own conversation follows: the pick, null back to your default, and the same pick again brings a drifted one back', () => {
    const t = followSetup();
    t.work.setWorkAgent(t.plan.id, LOCAL);
    expect(t.chat()).toEqual({ agent: { runtime: 'local', label: 'Local model' }, model: 'qwen3' });
    // Switched away by hand: the same pick again brings it back.
    t.chats.set('c1', { agent: { runtime: 'codex', label: 'Codex' }, model: 'gpt-5.5' });
    t.work.setWorkAgent(t.plan.id, LOCAL);
    t.work.setWorkAgent(t.plan.id, null);
    expect(t.followed).toEqual([
      ['ws:c1', LOCAL],
      ['ws:c1', LOCAL],
      ['ws:c1', undefined],
    ]);
    expect(t.chat()).toEqual({});
  });
});

