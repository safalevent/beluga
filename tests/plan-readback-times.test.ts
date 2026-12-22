import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
import type { Activity, Issue } from '../src/core/board/model.js';
import { BoardWork } from '../src/core/board/work.js';
import type { BodyInput } from '../src/core/plans/edit.js';
import { Plans } from '../src/core/plans/plans.js';
import { taskTimes } from '../src/core/plans/times.js';
import { PlansWork } from '../src/core/plans/work.js';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { PlanView } from '../src/companion/protocol.js';
import { planPageView } from '../src/companion/views.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/**
 * Reading a plan back says when things happened (plan_get, the Mac's cards, the phone): every
 * task, not only the ones at work, so a stuck task reads differently from one that just started,
 * and two read-backs can be put in order. All on a fixed clock.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 10, 19, 12, 0);

const moved = (at: number, now: string): Activity => ({ id: `a${at}`, at, by: { kind: 'claude' } as Activity['by'], kind: 'status', text: `moved this to ${now}`, now });
const issue = (id: string, key: string, status: Issue['status'], times: { created: number; updated: number; moves?: Activity[]; closed?: number }, worktrees: string[] = []): Issue =>
  ({ id: `i-${id}`, key, title: id, status, worktrees, blockedBy: [], brief: {}, activity: times.moves ?? [], createdAt: times.created, updatedAt: times.updated, ...(times.closed ? { closedAt: times.closed } : {}) }) as unknown as Issue;

// README went to review two hours ago and has sat there since; Guide is being worked now; Tag it was done yesterday.
const issues = (): Issue[] => [
  issue('readme', 'BLG-1', 'in_review', { created: NOW - 6 * HOUR, updated: NOW - 2 * HOUR, moves: [moved(NOW - 5 * HOUR, 'In Progress'), moved(NOW - 2 * HOUR, 'In Review')] }, ['w1']),
  issue('guide', 'BLG-2', 'in_progress', { created: NOW - 6 * HOUR, updated: NOW - 90 * MIN, moves: [moved(NOW - 90 * MIN, 'In Progress')] }, ['w1']),
  issue('vm', 'BLG-3', 'todo', { created: NOW - 6 * HOUR, updated: NOW - 6 * HOUR }),
  issue('tag', 'BLG-4', 'done', { created: NOW - 6 * HOUR, updated: NOW - 26 * HOUR, moves: [moved(NOW - 26 * HOUR, 'Done')], closed: NOW - 26 * HOUR }),
];

describe('a task’s times', () => {
  it('since it reached its status (its last status change), its last change, and when it closed', () => {
    const [readme, , vm, tag] = issues();
    expect(taskTimes(readme!)).toEqual({ since: NOW - 2 * HOUR, updated: NOW - 2 * HOUR });
    // Never moved: since it was made.
    expect(taskTimes(vm!)).toEqual({ since: NOW - 6 * HOUR, updated: NOW - 6 * HOUR });
    expect(taskTimes(tag!)?.closed).toBe(NOW - 26 * HOUR);
    // Its agent's step now counts as its last change.
    expect(taskTimes(readme!, { kind: 'working', since: NOW - MIN })?.updated).toBe(NOW - MIN);
  });

  it('a task that keeps no time says none (an older record), instead of a wrong one', () => {
    expect(taskTimes({ id: 'x', activity: [] } as unknown as Issue)).toBeUndefined();
  });
});

describe('the phone’s plan says when each task last changed (1.59)', () => {
  const ws = (id: string, name: string): Workspace => ({ id, projectId: 'api', name, path: `/tmp/${name}`, kind: 'chat', projectRoot: '/tmp/p', branch: `beluga/${name}`, createdAt: 0, external: false }) as unknown as Workspace;
  const BODY: BodyInput = { title: 'Parser', goal: 'A faster parser.', milestones: [{ id: 'm1', title: 'Fast', criteria: ['fast'], tasks: [{ id: 'a', title: 'Lexer' }] }] };

  it('since and updatedAt on each task once it is on the board, and an older phone ignores them', () => {
    const store = new Store(initialState('room'));
    store.dispatch({ type: 'projects', projects: [{ id: 'api', name: 'bob-api', root: '/tmp/bob-api', base: 'main', workspaces: [ws('main', 'bob-api')] } as Project] });
    const controller = { onWorktree: () => () => undefined } as unknown as WorkspaceController;
    const b = new Board({ store, dir: null, projectName: () => 'bob-api' });
    const work = new BoardWork({ store, board: b, controller, selfId: () => 'p-me', selfName: () => 'Kay', askClaude: () => undefined });
    const plans = new Plans({ store, dir: null });
    const plansWork = new PlansWork({ store, plans, board: work, git: null, askClaude: () => 'ask', intend: () => undefined, delayMs: 0 });
    const p = plans.create({ projectId: 'api', home: 'ws:main', autonomy: 'step' }, work.myClaude());
    plansWork.forRun('ws:main', 'p-me')!.tools!.write(BODY);
    // A draft: nothing on the board, no times.
    expect(PlanView.parse(planPageView(store.getState(), p.id)).milestones[0]!.tasks[0]!.updatedAt).toBeUndefined();
    plansWork.approve(p.id);
    const task = PlanView.parse(planPageView(store.getState(), p.id)).milestones[0]!.tasks[0]!;
    const made = store.getState().board.issues.find((i) => i.plan?.id === p.id)!;
    expect(task.since).toBe(taskTimes(made)!.since);
    expect(task.updatedAt).toBe(made.updatedAt);
    // Additive: a phone from before 1.59 parses the same view with the fields dropped.
    const older = PlanView.shape.milestones.element.shape.tasks.element.omit({ since: true, updatedAt: true }).strip();
    expect(older.parse(task)).not.toHaveProperty('updatedAt');
  });
});
