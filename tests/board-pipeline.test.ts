import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import { type Actor, DEFAULT_STAGES, stageName, stageOf, stagesOf } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';
import type { Project } from '../src/workspaces/types.js';

/** A board's own pipeline: stages people name, add, reorder and remove; tasks move through them. */

const me: Actor = { kind: 'person', id: 'p-me', name: 'Kay' };
const project = (id: string, name: string): Project => ({ id, name, root: `/tmp/${name}`, base: 'main', workspaces: [] }) as unknown as Project;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(dir: string | null = null) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [project('api', 'bob-api'), project('land', 'landing')] });
  const board = new Board({ store, dir, projectName: (id) => store.getState().projects.find((p) => p.id === id)?.name, now: () => 1_000_000, saveDelayMs: 0 });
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

  it('keeps a board’s pipeline, and the stage a task is in, across a restart', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-pipeline-'));
    dirs.push(dir);
    const first = setup(dir);
    const saved = first.board.setPipeline('api', custom);
    const qa = saved.find((s) => s.name === 'QA')!;
    const task = first.board.move(first.board.create({ projectId: 'api', title: 'Add auth' }, me).id, qa.id, {}, me);
    first.board.flush();
    const again = setup(dir);
    expect(again.stages()).toEqual(saved);
    expect(stageOf(again.board.need(task.id), again.stages()).id).toBe(qa.id);
  });

  it('reordering or removing stages moves no task but those in a removed stage', () => {
    const { board, stages } = setup();
    const saved = board.setPipeline('api', custom);
    const [review, qa] = [saved[2]!, saved[3]!];
    const inReview = board.move(board.create({ projectId: 'api', title: 'A' }, me).id, review.id, {}, me);
    const inQa = board.move(board.create({ projectId: 'api', title: 'B' }, me).id, qa.id, {}, me);
    const where = () => [inReview, inQa].map((t) => stageOf(board.need(t.id), stages()).name);
    expect(where()).toEqual(['In Review', 'QA']);
    // QA above In Review: each stays where it was.
    board.setPipeline('api', [saved[0]!, saved[1]!, qa, review, saved[4]!, saved[5]!]);
    expect(where()).toEqual(['In Review', 'QA']);
    // Back again: still where they were.
    board.setPipeline('api', saved);
    expect(where()).toEqual(['In Review', 'QA']);
    // In Review removed: its task lands in its status's first stage, now QA.
    board.setPipeline('api', saved.filter((s) => s.id !== review.id));
    expect(where()).toEqual(['QA', 'QA']);
  });

  it('a task made from a stage’s + lands in it in one step; a stage not on its status is refused', () => {
    const { board, stages } = setup();
    const qa = board.setPipeline('api', custom).find((s) => s.name === 'QA')!;
    const task = board.create({ projectId: 'api', title: 'Check it', status: 'in_review', stage: qa.id }, me);
    expect(stageOf(task, stages()).id).toBe(qa.id);
    expect(task.activity).toHaveLength(1);
    expect(() => board.create({ projectId: 'api', title: 'X', status: 'todo', stage: qa.id }, me)).toThrow(/pipeline/);
    expect(() => board.update(task.id, { stage: 'st_nowhere' }, me)).toThrow(/pipeline/);
  });

  it('moving to a status with no stage of its own keeps no stage id', () => {
    const { board, stages } = setup();
    board.setPipeline('api', custom);
    const moved = board.move(board.create({ projectId: 'api', title: 'Later' }, me).id, 'backlog', {}, me);
    expect(moved.status).toBe('backlog');
    expect(moved.stage).toBeUndefined();
    expect(stageOf(moved, stages()).name).toBe('Up Next');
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
