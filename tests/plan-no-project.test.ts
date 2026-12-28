import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { plansView } from '../src/companion/views.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** A plan with no project is in your chats, like its conversation; one for a new project gets a folder of its own (BLG-37). */

const ws = (id: string, projectId: string, name: string, kind: 'chat' | 'worktree'): Workspace =>
  ({ id, projectId, name, path: `/secret/${name}`, kind, projectRoot: '/secret/p', branch: `b/${name}`, createdAt: 0, external: false, askOnly: kind === 'chat' }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/secret/${name}`, base: 'main', workspaces: [] });

const BODY: BodyInput = {
  title: 'Trip site',
  goal: 'A site for the trip',
  milestones: [{ id: 'm1', title: 'First page', criteria: ['It opens'], tasks: [{ id: 't1', title: 'Write the page' }] }],
};

function setup(opts: { dir?: string | null; newProject?: boolean } = {}) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api'), { ...project('chats', 'Chats'), root: '' }] });
  const made: Array<{ projectId: string; name: string }> = [];
  const folders: string[] = [];
  let n = 0;
  const add = (w: Workspace): void => store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === w.projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string) => {
      made.push({ projectId, name });
      const w = ws(`w${++n}`, projectId, name, 'worktree');
      add(w);
      return w;
    },
    newChat: async (projectId: string, title: string) => {
      if (!store.getState().projects.some((p) => p.id === projectId)) throw new Error('Project not found');
      const w = ws(`c${++n}`, projectId, title, 'chat');
      add(w);
      return w;
    },
    renameChat: async () => undefined,
    archive: async () => true, retire: async () => true,
    manager: { setAgent: () => undefined, find: (id: string) => store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id) },
  } as unknown as WorkspaceController;
  // What launch.ts does: a new git project from the name, added to your projects.
  const newProject = async (name: string): Promise<string> => {
    folders.push(name);
    const id = `own-${name}`;
    store.dispatch({ type: 'projects', projects: [...store.getState().projects, project(id, name)] });
    return id;
  };
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: opts.dir ?? null, saveDelayMs: 0 });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: () => undefined, intend: () => undefined, delayMs: 0, git: null, ...(opts.newProject === false ? {} : { newProject }) });
  return { store, plans, work, made, folders };
}

describe('plans.create with no project (BLG-37)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it.each([undefined, 'chats'])('projectId %s: its conversation is one of your chats, and nothing is made', async (projectId) => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Plan my trip to Kyoto', ...(projectId ? { projectId } : {}) });
    expect(t.folders).toEqual([]);
    expect(plan.defaultProject).toBeUndefined();
    const home = t.store.getState().projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === plan.home);
    expect(home?.projectId).toBe('chats');
  });

  it('for a new project: a folder named from the goal, with the plan and its conversation there', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Plan my trip to Kyoto', newProject: true });
    expect(t.folders).toEqual(['plan-trip-kyoto']);
    expect(plan.defaultProject).toBe('own-plan-trip-kyoto');
    const home = t.store.getState().projects.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === plan.home);
    expect(home?.projectId).toBe('own-plan-trip-kyoto');
  });

  it('shows on the phone like any plan, with no folder path', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Plan my trip', newProject: true });
    const view = plansView(t.store.getState());
    expect(view.plans.map((p) => p.id)).toContain(plan.id);
    expect(JSON.stringify(view)).not.toContain('/secret');
  });
});
