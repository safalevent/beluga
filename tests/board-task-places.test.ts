import { describe, expect, it } from 'vitest';
import { createBoardToolDefs } from '../src/agent/board-tools.js';
import { Board } from '../src/core/board/board.js';
import type { TaskPlace, TaskPlaces } from '../src/core/board/task-places.js';
import { BoardWork } from '../src/core/board/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import type { MoveCaller } from '../src/machines/move-plan.js';
import { taskPlacesWith } from '../src/machines/task-places.js';
import { NOT_YOURS } from '../src/factory/access.js';
import type { FactoryView } from '../src/shared/factory.js';
import type { Place } from '../src/shared/places.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/** A board task on any place (BLG-1666): started on a factory with a model and Runs With, and moved there and back. */

const FACTORY_ID = 'f'.repeat(16) + 'rest-of-its-key';
const QWEN = { kind: 'local' as const, id: 'r1', endpoint: 'http://127.0.0.1:8080/v1', model: 'qwen3-coder', label: 'Qwen' };
const factory = { id: FACTORY_ID, name: 'lucebox', online: true, you: { signIns: [] }, runners: [QWEN] } as unknown as FactoryView;
const lucebox: Place = { id: FACTORY_ID.slice(0, 16), kind: 'factory', name: 'lucebox', platform: 'linux', online: true, factoryId: FACTORY_ID };
const ws = (id: string, projectId: string, name: string): Workspace => ({ id, projectId, name, path: `/tmp/${name}`, kind: 'worktree', projectRoot: '/tmp/p', branch: `beluga/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
const project = (id: string, name: string): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces: [] });

function setup(places?: TaskPlaces) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api')] });
  const asked: string[] = [];
  const calls: Array<[string, unknown[]]> = [];
  // The factory's daemon over its link: its project is there already, and it makes the worktree.
  const remote: MoveCaller = {
    call: async (method, ...args) => {
      calls.push([method, args]);
      if (method === 'machines.ready.start') return { id: 'run1', state: 'done', projectId: 'api-there' };
      if (method === 'workspaces.startWorktree') return 'there-1';
      throw new Error(`unexpected ${method}`);
    },
  };
  let n = 0;
  const controller = {
    onWorktree: () => () => undefined,
    newWorktree: async (projectId: string, name: string) => {
      const w = ws(`w${++n}`, projectId, name);
      store.dispatch({ type: 'projects', projects: store.getState().projects.map((p) => (p.id === projectId ? { ...p, workspaces: [...p.workspaces, w] } : p)) });
      return w;
    },
    landsByDefault: () => false,
    manager: {},
  } as unknown as WorkspaceController;
  const real = taskPlacesWith({
    places: () => [lucebox],
    factories: () => [factory],
    link: (id, work) => (id === lucebox.id ? work(remote) : Promise.reject(new Error('no link'))),
    local: { call: async () => undefined },
    project: async (id) => (id === 'api' ? { name: 'bob-api', origin: 'git@github.com:bob/api.git' } : undefined),
    hereName: () => 'Kay’s Mac',
    sleep: async () => undefined,
  });
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name });
  const work = new BoardWork({ store, board, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: (prompt) => void asked.push(prompt), places: places ?? real });
  return { store, board, work, calls, asked };
}

/** A board whose task has a worktree here, and the real place rules over a move that lands (or does what `there` says). */
function movable(there: () => Promise<string> = async () => 'there-7') {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ ...project('api', 'bob-api'), workspaces: [ws('w1', 'api', 'w1')] }] });
  const board = new Board({ store, dir: null, projectName: () => 'bob-api' });
  const moves: Array<{ worktree: string; runsWith: unknown }> = [];
  const signedIn = { ...factory, you: { signIns: ['claude'] } } as unknown as FactoryView;
  const rules = taskPlacesWith({ places: () => [lucebox], factories: () => [signedIn], link: () => Promise.reject(new Error('no link')), local: { call: async () => undefined }, project: async () => undefined, hereName: () => 'Kay’s Mac' });
  const places: TaskPlaces = {
    ...rules,
    moveThere: (_place, worktree, runsWith) => {
      moves.push({ worktree, runsWith });
      return there();
    },
  };
  return { store, board, places, moves };
}

const boardWork = (store: Store, board: Board, places: TaskPlaces, refusesMove?: () => string) => new BoardWork({ store, board, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined, places, ...(refusesMove ? { refusesMove } : {}) });

const toolCall = (work: BoardWork, name: string, channel = 'room') => {
  const defs = createBoardToolDefs(work.forRun(channel, 'p-me')!.tools!);
  return defs.find((d) => d.name === name)!.handler as (a: unknown, e: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
};

describe('a board task started on a factory (BLG-1666)', () => {
  it('its first run there uses the model and Runs With asked for, and the task keeps where it runs', async () => {
    const { board, work, calls, asked } = setup();
    const t = board.create({ projectId: 'api', title: 'Fix login', brief: { goal: 'Login works again.' } }, work.me());
    const there = await work.start(t.id, { claude: true, place: 'lucebox', agent: { runtime: 'claude', label: 'Claude', model: 'qwen3-coder' } });
    expect(there).toBe('there-1');
    const [method, [projectThere, prompt, opts]] = calls.find(([m]) => m === 'workspaces.startWorktree')!;
    expect(method).toBe('workspaces.startWorktree');
    expect(projectThere).toBe('api-there');
    expect(prompt).toContain(`Work on ${t.key}: Fix login.`);
    expect(prompt).toContain('Login works again.');
    expect(opts).toMatchObject({ agent: { model: 'qwen3-coder' }, runsWith: { kind: 'local', model: 'qwen3-coder', endpoint: QWEN.endpoint } });
    // Nothing started here: no worktree, no agent.
    expect(asked).toEqual([]);
    expect(board.need(t.id)).toMatchObject({ status: 'in_progress', assignee: work.me(), runsOn: { place: lucebox.id, name: 'lucebox', kind: 'factory', worktree: 'there-1', model: 'qwen3-coder', state: 'working' }, worktrees: [] });
    // A second start is refused: it runs there.
    await expect(work.start(t.id, { claude: true })).rejects.toThrow(/on lucebox/);
  });

  it('task_start takes place and model', async () => {
    const { board, work, calls } = setup();
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    const out = await toolCall(work, 'task_start')({ key: t.key, place: 'lucebox', model: 'qwen3-coder' }, {});
    expect(out.isError).toBeUndefined();
    expect(out.content[0]!.text).toContain(`Started ${t.key} on lucebox with qwen3-coder`);
    expect(calls.find(([m]) => m === 'workspaces.startWorktree')![1][2]).toMatchObject({ agent: { model: 'qwen3-coder' }, runsWith: { kind: 'local', model: 'qwen3-coder' } });
  });

  it('an unknown place or model is a plain error that lists what there is', async () => {
    const { board, work } = setup();
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    const start = toolCall(work, 'task_start');
    expect((await start({ key: t.key, place: 'nowhere' }, {})).content[0]!.text).toBe('There is no place called nowhere. Places: here, lucebox.');
    expect((await start({ key: t.key, place: 'lucebox', model: 'gpt-9' }, {})).content[0]!.text).toMatch(/lucebox has no model called gpt-9\. Models there: qwen3-coder/);
    expect(board.need(t.id).runsOn).toBeUndefined();
  });
});

describe('Move To on a task (BLG-1666)', () => {
  it('moves its worktree to the factory and back, and the task follows it', async () => {
    const moves: string[] = [];
    const place: TaskPlace = { id: lucebox.id, name: 'lucebox', kind: 'factory', online: true, factoryId: FACTORY_ID };
    let ctx!: ReturnType<typeof setup>;
    const places: TaskPlaces = {
      resolve: (w) => (w === 'here' ? 'here' : w === 'lucebox' || w === place.id ? place : undefined),
      names: () => ['here', 'lucebox'],
      defaultRunsWith: () => ({ kind: 'local', endpoint: QWEN.endpoint, model: QWEN.model }),
      start: async () => 'unused',
      moveThere: async (_p, worktree, runsWith) => {
        moves.push(`there:${worktree}:${runsWith?.kind}`);
        // The move archives the worktree here: the task doesn't ask what's next.
        ctx.board.worktreeGone(worktree, true, 'archived');
        return 'there-7';
      },
      moveHere: async (_p, worktree) => {
        moves.push(`here:${worktree}`);
        return 'w9';
      },
    };
    ctx = setup(places);
    const { board, work } = ctx;
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    const here = await work.start(t.id, { claude: true });
    expect(await work.moveTo(t.key, 'lucebox')).toBe(`${t.key} runs on lucebox now`);
    expect(moves).toEqual([`there:${here}:local`]);
    expect(board.need(t.id).runsOn).toMatchObject({ name: 'lucebox', worktree: 'there-7', state: 'working', runsWith: { kind: 'local' } });
    expect(board.need(t.id).worktreeGone).toBeUndefined();
    expect(await work.moveTo(t.key, 'here')).toBe(`${t.key} is here now`);
    expect(moves.at(-1)).toBe('here:there-7');
    expect(board.need(t.id).runsOn).toBeUndefined();
    expect(board.need(t.id).worktrees.at(-1)).toBe('w9');
  });

  it('a move that fails leaves the task where it was', async () => {
    const place: TaskPlace = { id: lucebox.id, name: 'lucebox', kind: 'factory', online: true };
    const places: TaskPlaces = { resolve: () => place, names: () => ['here', 'lucebox'], defaultRunsWith: () => undefined, start: async () => '', moveThere: async () => Promise.reject(new Error('link dropped')), moveHere: async () => '' };
    const { board, work } = setup(places);
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    await work.start(t.id, { claude: true });
    await expect(work.moveTo(t.key, 'lucebox')).rejects.toThrow('link dropped');
    expect(board.need(t.id).runsOn).toBeUndefined();
  });

  it('task_move_to moves it with the Runs With asked for, and lists the choices for one that isn’t there', async () => {
    const { store, board, places, moves } = movable();
    const work = boardWork(store, board, places);
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    board.linkWorktree(t.id, 'w1', { branch: 'beluga/w1', name: 'w1' }, work.me());
    const move = toolCall(work, 'task_move_to');
    expect((await move({ key: t.key, place: 'lucebox', runs_with: 'mine:codex' }, {})).content[0]!.text).toMatch(/Choices there: mine:claude .*qwen3-coder/);
    expect((await move({ key: t.key, place: 'nowhere' }, {})).content[0]!.text).toBe('There is no place called nowhere. Places: here, lucebox.');
    expect(moves).toEqual([]);
    const out = await move({ key: t.key, place: 'lucebox', runs_with: 'qwen3-coder' }, {});
    expect(out.isError).toBeUndefined();
    expect(moves).toEqual([{ worktree: 'w1', runsWith: { kind: 'local', endpoint: QWEN.endpoint, model: 'qwen3-coder' } }]);
    expect(board.need(t.id).runsOn).toMatchObject({ name: 'lucebox', worktree: 'there-7', model: 'qwen3-coder', state: 'working' });
  });

  it('task_move_to on its own worktree answers before the move, which waits for this turn to end', async () => {
    let land!: (id: string) => void;
    const { store, board, places } = movable(() => new Promise<string>((r) => (land = r)));
    const work = boardWork(store, board, places);
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    board.linkWorktree(t.id, 'w1', { branch: 'beluga/w1', name: 'w1' }, work.me());
    const out = await toolCall(work, 'task_move_to', 'ws:w1')({ key: t.key, place: 'lucebox' }, {});
    expect(out.isError).toBeUndefined();
    expect(board.need(t.id).runsOn?.state).toBe('moving');
    // A second ask while it moves is refused.
    expect((await toolCall(work, 'task_move_to')({ key: t.key, place: 'lucebox' }, {})).isError).toBe(true);
    land('there-7');
    await waitFor(() => board.need(t.id).runsOn?.state === 'working');
  });

  it('on a factory, a member who may not move the task is refused before anything moves', async () => {
    const { store, board, places, moves } = movable();
    const work = boardWork(store, board, places, () => NOT_YOURS);
    const t = board.create({ projectId: 'api', title: 'Fix login' }, work.me());
    board.linkWorktree(t.id, 'w1', { branch: 'beluga/w1', name: 'w1' }, work.me());
    expect(await toolCall(work, 'task_move_to')({ key: t.key, place: 'lucebox' }, {})).toMatchObject({ isError: true, content: [{ text: NOT_YOURS }] });
    expect(moves).toEqual([]);
  });
});

describe('the Mac board’s Runs on (BLG-1666)', () => {
  it('Start defaults to Run New Work On, a factory gets your Runs With, and Move To lists where it can go', async () => {
    const { moveTargets, placeOpts, runsOnLine, startPlace } = await import('../packages/mac/src/tasks/task-place-model.js');
    const here: Place = { id: 'here', kind: 'here', name: 'This Mac', platform: 'macos', online: true };
    const places = [here, lucebox];
    expect(startPlace('here', places)).toBeUndefined();
    expect(startPlace('best', places)).toBeUndefined();
    expect(startPlace(lucebox.id, places)).toBe(lucebox);
    expect(placeOpts(lucebox, () => ({ kind: 'mine', agent: 'claude' }))).toEqual({ place: lucebox.id, runsWith: { kind: 'mine', agent: 'claude' } });
    expect(placeOpts(undefined, () => undefined)).toEqual({});
    const away = { runsOn: { place: lucebox.id, name: 'lucebox', kind: 'factory' as const, model: 'qwen3-coder', state: 'working' as const, at: 0 } };
    expect(runsOnLine(away)).toBe('Runs on lucebox · qwen3-coder');
    expect(moveTargets(away, false, places)).toEqual([here]);
    expect(moveTargets({}, true, places)).toEqual([lucebox]);
    expect(moveTargets({}, false, places)).toEqual([]);
  });
});
