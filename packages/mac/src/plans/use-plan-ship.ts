import { type Plan, planProjects } from '@beluga/core/plans/model.js';
import { shipLead, shipRepos } from '@beluga/core/plans/ship.js';
import type { IconName } from '../components/Icon.js';
import { openSheet } from '../lib/sheets.js';
import { whileBusy } from '../lib/ws-busy.js';
import { usePlanActions, usePlanDone } from './use-plans.js';

/** The plan's next step to main, as the toolbar's main button of its home worktree. */
export interface PlanShipButton {
  readonly label: string;
  readonly hint: string;
  readonly icon: IconName;
  readonly run: () => void;
}

/**
 * A done plan's way to main from its home worktree's toolbar (the same step its page offers, see
 * core/plans/ship.ts). Open PR, Merge and Merge into Main run here; what needs a look first
 * (conflicts, checks still running, the project's own last step) opens the plan's page.
 */
export function usePlanShip(plan: Plan | undefined, wsId: string): PlanShipButton | undefined {
  const { api, act, open } = usePlanActions();
  const doneIn = usePlanDone(plan);
  if (!plan?.branch) return undefined;
  const lead = shipLead(shipRepos(plan, doneIn));
  const branch = plan.branch;
  const several = planProjects(plan).length > 1;
  const all = `${branch}: every milestone’s work`;
  const busy = (run: () => Promise<unknown>, done: string): void => void whileBusy(wsId, () => act(run, done));
  const openPlan: PlanShipButton = { label: 'Open Plan', hint: `The plan’s next step to main is on its page (${branch})`, icon: 'flag', run: () => open(plan.id) };
  switch (lead?.action.kind) {
    case 'open':
      return { label: several ? 'Open Plan PRs' : 'Open Plan PR', hint: `One pull request of ${all}`, icon: 'pr', run: () => busy(() => api.openPr(plan.id), several ? 'Opened a pull request in each project' : 'Opened the plan’s pull request') };
    case 'merge':
      return { label: 'Merge Plan', hint: `Merges ${all}, into main on GitHub`, icon: 'merge', run: () => busy(() => api.mergePr(plan.id), 'Merged: the plan’s tasks are Done') };
    case 'local':
      return {
        label: 'Merge Plan into Main',
        hint: `Merges ${all}, into main here`,
        icon: 'merge',
        run: () =>
          openSheet({
            kind: 'confirm',
            title: `Merge ${branch} into main here?`,
            message: `${several ? 'Each project’s main folder' : 'The main folder'} must be on main with no uncommitted changes. The plan’s tasks go to Done.`,
            confirm: 'Merge',
            run: () => busy(() => api.mergeLocal(plan.id), 'Merged into main: the plan’s tasks are Done'),
          }),
      };
    default:
      return openPlan;
  }
}
