import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { FALLBACK_FOLDER, folderNameFor, freeName, isProjectless } from '../src/core/plans/own-folder.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { plansView } from '../src/companion/views.js';
import { PLANS_API } from '../src/ipc/plans-api.js';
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

const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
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

describe('a plan’s own folder name', () => {
  it('comes from the goal’s first words, plain and short', () => {
    expect(folderNameFor('Plan my trip to Kyoto: flights, hotels and a day plan')).toBe('plan-trip-kyoto-flights-hotels');
    expect(folderNameFor('Café menu: résumé page!')).toBe('cafe-menu-resume-page');
    expect(folderNameFor('../../etc/passwd')).toBe('etc-passwd');
    expect(folderNameFor('   ')).toBe(FALLBACK_FOLDER);
    expect(folderNameFor('to the')).toBe(FALLBACK_FOLDER);
    expect(folderNameFor('a'.repeat(100)).length).toBeLessThanOrEqual(40);
  });

  it('takes the next free number when the name is taken', () => {
    const taken = new Set(['trip', 'trip-2']);
    expect(freeName('trip', (x) => taken.has(x))).toBe('trip-3');
    expect(freeName('new', (x) => taken.has(x))).toBe('new');
  });

  it('no project is none given, empty, or Chats', () => {
    expect([undefined, '', 'chats'].map(isProjectless)).toEqual([true, true, true]);
    expect(isProjectless('api')).toBe(false);
  });
});

describe('plans.create with no project (BLG-37)', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('the API takes a plan with no projectId', () => {
    expect(PLANS_API['plans.create'].args.safeParse([{ goal: 'Plan my trip' }]).success).toBe(true);
    expect(PLANS_API['plans.create'].args.safeParse([{ projectId: 'api', goal: 'Plan my trip' }]).success).toBe(true);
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

  it('a plan with a project keeps it: no new folder', async () => {
    const t = setup();
    const plan = await t.work.create({ projectId: 'api', goal: 'Take payments' });
    expect(plan.defaultProject).toBe('api');
    expect(t.folders).toEqual([]);
  });

  it('without the app to make a folder, it says to pick a project', async () => {
    const t = setup({ newProject: false });
    await expect(t.work.create({ goal: 'Plan my trip', newProject: true })).rejects.toThrow(/pick one you have/);
  });

  it('is saved and reopened with its own project', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-plan-own-'));
    const t = setup({ dir });
    const plan = await t.work.create({ goal: 'Plan my trip', newProject: true });
    t.plans.flush();
    const again = new Plans({ store: new Store(initialState('room')), dir, saveDelayMs: 0 });
    expect(again.get(plan.id)).toMatchObject({ id: plan.id, defaultProject: 'own-plan-trip', home: plan.home, status: 'draft' });
  });

  it('runs: approved, its milestone’s worktree is made in the plan’s own project', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Plan my trip', newProject: true });
    t.work.forRun(plan.home, 'p-me')!.tools!.write(BODY);
    t.work.approve(plan.id);
    await tick();
    expect(t.made).toEqual([expect.objectContaining({ projectId: 'own-plan-trip' })]);
    const task = t.store.getState().board.issues.find((i) => i.title === 'Write the page');
    expect(task).toMatchObject({ projectId: 'own-plan-trip', status: 'in_progress' });
  });

  it('shows on the phone like any plan, with no folder path', async () => {
    const t = setup();
    const plan = await t.work.create({ goal: 'Plan my trip', newProject: true });
    const view = plansView(t.store.getState());
    expect(view.plans.map((p) => p.id)).toContain(plan.id);
    expect(JSON.stringify(view)).not.toContain('/secret');
  });
});
