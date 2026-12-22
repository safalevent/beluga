import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { BoardWork } from '../src/core/board/work.js';
import { DEFAULT_PARALLEL } from '../src/core/plans/model.js';
import { Plans } from '../src/core/plans/plans.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import {
  PLAN_DEFAULTS,
  type PlanDefaults,
  planDefaultsOf,
  planStartWith,
  withPlanDefaults,
} from '../src/shared/plan-defaults.js';
import { Settings } from '../src/shared/settings-schema.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** BLG-1366: every new plan starts the way you plan, wherever it is made; many milestones at once warns. */

const ws = (id: string, projectId: string, name: string): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind: 'chat', projectRoot: '/tmp/p', branch: `b/${name}`, createdAt: 0, external: false, askOnly: true }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces: [] });

function setup(planDefaults?: PlanDefaults) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
  if (planDefaults) store.dispatch({ type: 'prefs', prefs: { planDefaults } });
  let n = 0;
  const controller = {
    onWorktree: () => () => undefined,
    newChat: async (projectId: string, title: string) => {
      const w = ws(`c${++n}`, projectId, title);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      return w;
    },
    renameChat: async () => undefined,
    manager: { setAgent: () => undefined, find: () => undefined },
  } as unknown as WorkspaceController;
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const boardWork = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
  const plans = new Plans({ store, dir: null, saveDelayMs: 0 });
  const work = new PlansWork({ store, plans, board: boardWork, controller, askClaude: () => undefined, intend: () => undefined, delayMs: 0, git: null });
  return { store, plans, work, controller };
}

const MINE: PlanDefaults = { autonomy: 'autopilot', fullAuto: true, maxParallel: 12, testsAt: 'end' };

describe('how you plan (BLG-1366)', () => {
  it('reads what is saved, and lets one bad part fall back alone', () => {
    expect(planDefaultsOf(undefined)).toEqual(PLAN_DEFAULTS);
    expect(planDefaultsOf({ maxParallel: 6 })).toEqual({ ...PLAN_DEFAULTS, maxParallel: 6 });
    expect(Settings.parse({}).planDefaults).toBeUndefined();
    expect(Settings.parse({ planDefaults: { ...MINE, maxParallel: 999, autonomy: 'wild' } }).planDefaults).toEqual({ ...MINE, maxParallel: DEFAULT_PARALLEL, autonomy: 'gated' });
  });

  it('a new plan takes what it was given, else your defaults; Never wait for me only on Autopilot', () => {
    expect(planStartWith({}, MINE)).toEqual(MINE);
    expect(planStartWith({ autonomy: 'step' }, MINE)).toMatchObject({ autonomy: 'step', fullAuto: false, maxParallel: 12, testsAt: 'end' });
    // Autopilot, as your defaults: Never wait for me comes with it, unless it was said.
    expect(planStartWith({ autonomy: 'autopilot' }, MINE).fullAuto).toBe(true);
    expect(planStartWith({ autonomy: 'autopilot', fullAuto: false }, MINE).fullAuto).toBe(false);
    expect(planStartWith({ autonomy: 'autopilot' }, { ...MINE, autonomy: 'gated' }).fullAuto).toBe(false);
    expect(planStartWith({ fullAuto: true }, undefined)).toMatchObject({ autonomy: 'autopilot', fullAuto: true });
    expect(planStartWith({ maxParallel: 2, testsAt: 'milestone' }, MINE)).toMatchObject({ maxParallel: 2, testsAt: 'milestone' });
  });

  it('a change merges into what is saved, and leaving Autopilot drops Never wait for me', () => {
    expect(withPlanDefaults(undefined, { maxParallel: 4 })).toEqual({ ...PLAN_DEFAULTS, maxParallel: 4 });
    expect(withPlanDefaults(MINE, { autonomy: 'gated' })).toEqual({ ...MINE, autonomy: 'gated', fullAuto: false });
    expect(withPlanDefaults(MINE, { testsAt: 'milestone' })).toEqual({ ...MINE, testsAt: 'milestone' });
  });

  it('every way to make a plan starts from your defaults', async () => {
    const t = setup(MINE);
    // New Plan with nothing picked (the phone, Your Mac's start_plan).
    const made = await t.work.create({ projectId: 'api', goal: 'Take payments' });
    expect(made).toMatchObject({ autonomy: 'autopilot', fullAuto: true, maxParallel: 12, testsAt: 'end' });
    // What New Plan picked wins.
    const picked = await t.work.create({ projectId: 'api', goal: 'Refunds', autonomy: 'step', maxParallel: 2, testsAt: 'milestone' });
    expect(picked).toMatchObject({ autonomy: 'step', maxParallel: 2, testsAt: 'milestone' });
    expect(picked.fullAuto).toBeUndefined();
    // A chat's Plan with Tasks.
    const chat = await t.controller.newChat('api', 'Ideas');
    expect(t.work.here(`ws:${chat!.id}`)).toMatchObject({ autonomy: 'autopilot', fullAuto: true, maxParallel: 12, testsAt: 'end' });
  });
});

