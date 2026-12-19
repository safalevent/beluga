import { landedUp, reviewTask } from '../../workspaces/plastic-tasks.js';
import type { PlanPr } from './model.js';
import type { PlanGit } from './plan-git.js';
import type { WorkspaceController } from '../workspace-controller.js';

/**
 * A plan on a Plastic-mode project (no git, docs/plastic.md › Plans): its branch is
 * `<P>/beluga-plan-<name>` under the project's worked-on branch (the main folder's unless one is set), a passed milestone's task branches
 * merge into it on the server (merge-to; a conflict is fixed in a hidden workspace with Beluga's
 * markers), and at the end it merges into P, or goes to a Plastic code review when the board says
 * so. Nothing is ever pushed: what's checked in is on the server. No pull requests: `git`'s openPr
 * says the project isn't on GitHub, so the plan finishes here.
 */
export function plasticPlanGit(controller: WorkspaceController, git: Pick<PlanGit, 'openPr'>): PlanGit {
  const m = controller.manager;
  const root = (projectId: string): string => m.repoProject(projectId).root;
  // Reviews asked for here (cm finds older ones by their branch).
  const reviews = new Map<string, number>();
  const asPr = (number: number, title: string, merged: boolean, review: NonNullable<PlanPr['review']> = 'REVIEW_REQUIRED'): PlanPr => ({ number, url: '', state: merged ? 'MERGED' : 'OPEN', title, draft: false, checks: 'none', ...(merged ? {} : { review }) });
  // The review's state in Plastic (B22-63): Under review, Reviewed or Rework required, in a pull request's words.
  const statusOf = async (at: string, id: number): Promise<NonNullable<PlanPr['review']>> => {
    const status = (await m.cm(at, ['find', 'review', `where id=${id}`, '--format={status}', '--nototal']).catch(() => '')).trim().split(/\r?\n/).at(-1)?.replace(/^Status\s+/i, '') ?? '';
    return /^reviewed$/i.test(status) ? 'APPROVED' : /rework/i.test(status) ? 'CHANGES_REQUESTED' : 'REVIEW_REQUIRED';
  };
  return {
    ensureBranch: (projectId, branch) => m.planBranchOnPlastic(projectId, branch),
    mergeInto: (projectId, into, branches, keep) => m.mergeIntoPlanOnPlastic(projectId, into, branches, keep),
    mainRef: (projectId) => m.workedOn(m.repoProject(projectId)),
    // A task made before the plan had a branch is under P: in it once nothing of it is left to merge there.
    inMain: (projectId, branch) => landedUp(m.cm, root(projectId), branch),
    // Plastic keeps a branch with changesets: only the task's folder goes.
    retire: async (_projectId, workspaceId) => {
      const ws = workspaceId ? m.find(workspaceId) : undefined;
      if (ws && !ws.archived) await controller.archive(ws.id, false, { quiet: true });
    },
    // The plan's review, merged once its branch is in P.
    findPr: async (projectId, branch) => {
      const at = root(projectId);
      const id = reviews.get(branch) ?? Number((await m.cm(at, ['find', 'review', `where target='br:${branch}'`, '--format={id}', '--nototal'])).trim().split(/\s+/).at(-1));
      if (!id) return undefined;
      reviews.set(branch, id);
      const merged = await landedUp(m.cm, at, branch);
      return asPr(id, branch, merged, merged ? undefined : await statusOf(at, id));
    },
    openPr: (projectId, branch, title, body) => git.openPr(projectId, branch, title, body),
    push: async () => undefined,
    // A review doesn't merge in Plastic either: Merge into P on the plan's page merges its branch (mergeLocal, B22-63).
    mergePr: async (_projectId, number) => {
      throw new Error(`Plastic review #${number} doesn’t merge by itself: use Merge on the plan’s page, or merge its branch in Plastic`);
    },
    mergeLocal: (projectId, branch) => m.mergePlanOnPlastic(projectId, branch),
    review: async (projectId, branch, title) => {
      const id = await reviewTask(m.cm, { dir: root(projectId), branch }, title);
      reviews.set(branch, id);
      return asPr(id, title, false);
    },
  };
}
