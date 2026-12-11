import type { BoardState } from '../board/model.js';
import { DEFAULT_AUTONOMY, DEFAULT_PARALLEL, type Plan } from '../plans/model.js';
import { type PlanView, planView } from '../plans/progress.js';
import type { SharedPlan } from './model.js';

/**
 * A teammate's shared plan as a view the plan canvas can draw (read-only). Their board and their
 * runs stay on their Mac, so it is drawn as written: its milestones, tasks and what waits on what,
 * nothing running. Browser-safe: the Mac app runs it.
 */

const NO_BOARD: BoardState = { enabled: false, issues: [], projects: {}, autoTasks: false };

export function sharedPlanView(shared: SharedPlan): PlanView {
  const plan: Plan = {
    id: shared.id,
    defaultProject: shared.projectId,
    perRepo: true,
    home: '',
    status: shared.status,
    draft: shared.body,
    draftRev: shared.rev,
    autonomy: DEFAULT_AUTONOMY,
    maxParallel: DEFAULT_PARALLEL,
    testsAt: 'milestone',
    paused: false,
    runs: {},
    activity: [],
    createdAt: shared.updatedAt,
    updatedAt: shared.updatedAt,
  };
  return planView(plan, NO_BOARD);
}
