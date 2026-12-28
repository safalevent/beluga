import { describe, expect, it } from 'vitest';
import { Board } from '../src/core/board/board.js';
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
