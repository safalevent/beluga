import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { type Actor, DEFAULT_STAGES, stageName, stageOf, stagesOf } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project } from '../src/workspaces/types.js';

/** A board's own pipeline (B2-12): stages people name, add, reorder and remove; tasks move through them. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };
const project = (id: string, name: string): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces: [] }) as unknown as Project;

function setup() {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api'), project('land', 'landing')] });
  const board = new Board({ store, dir: null, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name, now: () => 1_000_000, saveDelayMs: 0 });
  return { store, board, stages: () => stagesOf(store.getState().board, 'api') };
}

/** The built-in pipeline with QA added after In Review, Backlog removed, and Ready renamed. */
const custom = [
  { id: 'todo', name: 'Up Next', status: 'todo' as const },
  { id: 'in_progress', name: 'In Progress', status: 'in_progress' as const },
  { id: 'in_review', name: 'In Review', status: 'in_review' as const },
  { name: 'QA', status: 'in_review' as const },
  { id: 'done', name: 'Done', status: 'done' as const },
  { id: 'canceled', name: 'Canceled', status: 'canceled' as const },
];

describe('a board’s own pipeline', () => {
  it('keeps the stages in order, renamed, added and removed; empty goes back to the built-in one', () => {
    const { board, stages } = setup();
    expect(stages()).toBe(DEFAULT_STAGES);
    const saved = board.setPipeline('api', custom);
    expect(saved.map((s) => s.name)).toEqual(['Up Next', 'In Progress', 'In Review', 'QA', 'Done', 'Canceled']);
    expect(saved[3]!.id).toMatch(/^st_/);
    expect(stages()).toEqual(saved);
    // Reordered: QA before In Review.
    board.setPipeline('api', [saved[0]!, saved[1]!, saved[3]!, saved[2]!, saved[4]!, saved[5]!]);
    expect(stages().map((s) => s.name)).toEqual(['Up Next', 'In Progress', 'QA', 'In Review', 'Done', 'Canceled']);
    board.setPipeline('api', []);
    expect(stages()).toBe(DEFAULT_STAGES);
  });

  it('refuses a pipeline without a stage Beluga moves tasks into, or with two stages of one name', () => {
    const { board } = setup();
    expect(() => board.setPipeline('api', custom.filter((s) => s.status !== 'in_review'))).toThrow(/In Review/);
    expect(() => board.setPipeline('api', [...custom, { name: 'qa', status: 'done' }])).toThrow(/two stages/);
    expect(() => board.setPipeline('api', [...custom, { name: '  ', status: 'done' }])).toThrow(/name/);
  });

  it('moves a task through its stages; Beluga’s own moves land in a status’s first stage', () => {
    const { board, stages } = setup();
    const qa = board.setPipeline('api', custom).find((s) => s.name === 'QA')!;
    const task = board.create({ projectId: 'api', title: 'Add auth' }, me);
    expect(stageOf(task, stages()).name).toBe('Up Next');
    let moved = board.move(task.id, qa.id, {}, me);
    expect(moved).toMatchObject({ status: 'in_review', stage: qa.id });
    expect(moved.activity.at(-1)!.text).toMatch(/QA/);
    moved = board.move(task.id, 'in_review', {}, me);
    expect(moved.stage).toBeUndefined();
    expect(stageName(board.state(), moved)).toBe('In Review');
    moved = board.move(task.id, qa.id, {}, me);
    // A pull request merging (any status change Beluga makes) takes it to Done's first stage.
    const done = board.update(task.id, { status: 'done' }, me);
    expect(done.stage).toBeUndefined();
    expect(stageName(board.state(), done)).toBe('Done');
  });

  it('a task whose stage is removed goes to its status’s first stage; Backlog tasks show in the first Ready stage', () => {
    const { board, stages } = setup();
    const saved = board.setPipeline('api', custom);
    const qa = saved.find((s) => s.name === 'QA')!;
    const task = board.move(board.create({ projectId: 'api', title: 'Add auth' }, me).id, qa.id, {}, me);
    board.setPipeline('api', saved.filter((s) => s.id !== qa.id));
    expect(board.need(task.id).stage).toBeUndefined();
    const later = board.create({ projectId: 'api', title: 'Later', status: 'backlog' }, me);
    expect(stageOf(later, stages()).name).toBe('Up Next');
  });

  it('a board synced with a tracker keeps the built-in pipeline and can’t get its own', () => {
    const { board, store } = setup();
    board.setPipeline('api', custom);
    store.dispatch({ type: 'board_sync', projectId: 'api', sync: { provider: 'linear', team: 'Eng', teamKey: 'ENG', auto: true, linked: 0 } });
    expect(stagesOf(store.getState().board, 'api')).toBe(DEFAULT_STAGES);
    expect(() => board.setPipeline('api', custom)).toThrow(/tracker/);
    // Another board is unaffected.
    expect(board.setPipeline('land', custom)).toHaveLength(6);
  });
});
