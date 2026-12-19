import { onGitHub } from '../branch-state.js';
import type { DomainState } from '../store.js';
import { type PlanDone, lastStepRan, planDoneOr } from '../../shared/plan-done.js';
import { type Plan, type PlanAlong, type PlanPr, planProjects } from './model.js';

/**
 * A plan's way into main once its work is on its branch: worked out repo by repo, as each has its own
 * pull request, its own conflicts with main and its own last step (beluga.json "planDone"). The
 * plan's page shows the step to take (lead) and the pilot takes it in every repo that is at it, so
 * the two never disagree. Pure and browser-safe.
 */

/** What to do in one repo. */
export type ShipAction =
  | { readonly kind: 'open'; readonly again: boolean }
  /** Merge the branch into main here: no pull request. */
  | { readonly kind: 'local' }
  /** Move the repo's tasks to a status. */
  | { readonly kind: 'status'; readonly status: 'in_review' | 'done' }
  /** Ask the plan's agent to do the project's next steps. */
  | { readonly kind: 'agent' }
  /** The project's own last step ran, and nothing changed since. */
  | { readonly kind: 'ran' }
  | { readonly kind: 'catching_up'; readonly main: string }
  | { readonly kind: 'fixing'; readonly files: readonly string[] }
  | { readonly kind: 'stuck'; readonly files: readonly string[] }
  /** Plastic: files that aren't text both changed wait for your side of each (B22-61). */
  | { readonly kind: 'pick'; readonly files: readonly string[] }
  | { readonly kind: 'resolve' }
  | { readonly kind: 'draft' }
  | { readonly kind: 'queued' }
  | { readonly kind: 'wait' }
  | { readonly kind: 'merge' }
  | { readonly kind: 'merged' };

/** One repo the plan's work isn't in main in yet. */
export interface ShipRepo {
  readonly project: string;
  readonly pr?: PlanPr;
  readonly action: ShipAction;
}

const PR_DONE: PlanDone = { do: 'pr' };

/** The step for one repo: where its branch stands there (`there`), what its plans do at the end (`done`), and whether that ran (`ran`). A pull request it has already is still followed. */
export function shipAction(there: Pick<PlanAlong, 'pr' | 'mainMerge'> | undefined, done: PlanDone = PR_DONE, ran = false): ShipAction {
  const main = there?.mainMerge;
  const pr = there?.pr;
  if (main?.conflict?.binary?.length) return { kind: 'pick', files: main.conflict.files };
  if (main?.conflict) return { kind: main.conflict.stuck ? 'stuck' : 'fixing', files: main.conflict.files };
  if (main) return { kind: 'catching_up', main: main.main };
  if (done.do !== 'pr' && (!pr || pr.state === 'CLOSED')) return done.do !== 'merge' && ran ? { kind: 'ran' } : done.do === 'merge' ? { kind: 'local' } : done.do === 'status' ? { kind: 'status', status: done.status } : { kind: 'agent' };
  if (!pr || pr.state === 'CLOSED') return { kind: 'open', again: pr?.state === 'CLOSED' };
  if (pr.state === 'MERGED') return { kind: 'merged' };
  if (pr.conflicts) return { kind: 'resolve' };
  if (pr.draft) return { kind: 'draft' };
  if (pr.autoMerge) return { kind: 'queued' };
  if (pr.checks === 'pending' || pr.checks === 'failing' || pr.review === 'REVIEW_REQUIRED' || pr.review === 'CHANGES_REQUESTED' || pr.mergeState === 'blocked' || pr.mergeState === 'checking') return { kind: 'wait' };
  return { kind: 'merge' };
}

/** What each project's plans do at the end: its beluga.json "planDone", else a pull request on GitHub, else merge here. */
export const planDoneIn = (state: Pick<DomainState, 'projects' | 'gh'>, project: string): PlanDone => planDoneOr(state.projects.find((p) => p.id === project)?.scripts?.planDone, onGitHub(state, { projectId: project }));

/** The repos a plan's work isn't in main in yet, each with its step, in the plan's order. */
export function shipRepos(plan: Plan, doneIn: (project: string) => PlanDone = () => PR_DONE): readonly ShipRepo[] {
  const repos = planProjects(plan);
  return repos
    .filter((p) => !plan.along?.[p]?.shipped)
    .map((project) => {
      const there = plan.along?.[project];
      // In one repo, anything that happened on the plan since offers the step again; in several, what happens in another doesn't.
      const ran = repos.length === 1 ? lastStepRan(plan.activity) : there?.lastStepAt !== undefined;
      return { project, ...(there?.pr ? { pr: there.pr } : {}), action: shipAction(there, doneIn(project), ran) };
    });
}

/** What waits for you first, then what you can do, then what goes on by itself. */
const ORDER: readonly ShipAction['kind'][] = ['stuck', 'resolve', 'fixing', 'catching_up', 'open', 'local', 'status', 'agent', 'draft', 'wait', 'merge', 'queued', 'ran', 'merged'];

/** The step the plan's page offers now, and the repos that are at it (each is taken there at once). */
export function shipLead(repos: readonly ShipRepo[]): { readonly action: ShipAction; readonly at: readonly ShipRepo[] } | undefined {
  for (const kind of ORDER) {
    const at = repos.filter((r) => r.action.kind === kind);
    if (at.length) return { action: at[0]!.action, at };
  }
  return undefined;
}
