import type { BranchStep, BranchStepId } from './branch-state.js';

/**
 * One button for a chat that works in several worktrees: what it does for all of them, from each
 * one's own next step (branch-state.ts). A click never does something its words don't say: it acts on
 * several only when they share the step, names the worktree when only one has something to do, and
 * otherwise opens the menu, where each worktree has its own row. Pure and browser-safe.
 */

/** The steps one click may take in several worktrees: git or GitHub does them, and none opens a sheet of its own for one worktree. */
const TOGETHER: ReadonlySet<BranchStepId> = new Set<BranchStepId>(['merge_pr', 'merge_auto', 'pr', 'push', 'update_branch', 'mark_ready', 'rerun_checks', 'update_main', 'land', 'archive']);

export interface WorktreeNext {
  readonly id: string;
  /** Its next step. None: nothing to do there. */
  readonly step?: BranchStep;
  /** Its step has to wait (its agent works, its plan isn't done). */
  readonly waits?: boolean;
}

/** A step several worktrees share but take one at a time (each asks first, or some have to wait). */
export interface SharedStep {
  readonly step: BranchStep;
  /** The worktrees that can take it now, out of `total`. */
  readonly ids: readonly string[];
  readonly total: number;
}

export type SeveralNext =
  /** The same step in `ids`, out of `total` worktrees. */
  | { readonly kind: 'together'; readonly step: BranchStep; readonly ids: readonly string[]; readonly total: number }
  /** Only this one has something to do. */
  | { readonly kind: 'one'; readonly step: BranchStep; readonly id: string }
  /** `count` worktrees have a step and one click can't stand for them: pick in the menu. `shared`: it is the same step in all of them. */
  | { readonly kind: 'pick'; readonly count: number; readonly shared?: SharedStep }
  | { readonly kind: 'none' };

export function nextOfSeveral(worktrees: readonly WorktreeNext[]): SeveralNext {
  const withStep = worktrees.flatMap(({ id, step, waits }) => (step ? [{ id, step, waits: Boolean(waits) }] : []));
  const ready = withStep.filter((w) => !w.waits);
  const first = ready[0];
  if (!first) return withStep.length ? { kind: 'pick', count: withStep.length } : { kind: 'none' };
  const same = withStep.every((w) => w.step.id === first.step.id);
  const pick: SeveralNext = { kind: 'pick', count: withStep.length, ...(same ? { shared: { step: first.step, ids: ready.map((w) => w.id), total: worktrees.length } } : {}) };
  if (withStep.length === 1) return { kind: 'one', step: first.step, id: first.id };
  if (ready.length < 2 || !TOGETHER.has(first.step.id) || ready.some((w) => w.step.id !== first.step.id)) return pick;
  // Archiving them all puts the whole chat away: never while one is still worked in, or has nothing on it yet.
  if (first.step.id === 'archive' && ready.length < worktrees.length) return pick;
  return { kind: 'together', step: first.step, ids: ready.map((w) => w.id), total: worktrees.length };
}

/** What the button says for a step taken together: "Squash and Merge All", "Create 2 PRs", "Push 2 of 3". `own`: the step's own words, with the way to merge you use. */
export function togetherLabel(id: BranchStepId, count: number, total: number, own: string): string {
  const all = count === total;
  const which = all ? 'All' : `${count} of ${total}`;
  const n = all ? 'All' : String(count);
  switch (id) {
    case 'pr':
      return `Create ${n} PRs`;
    case 'push':
      return `Push ${which}`;
    case 'merge_auto':
      return `Merge ${which} When Ready`;
    case 'update_branch':
      return `Update ${n} Branches`;
    case 'mark_ready':
      return `Mark ${which} Ready`;
    case 'rerun_checks':
      return `Re-run Checks in ${which}`;
    case 'update_main':
      return all ? 'Update All Main Folders' : `Update ${count} Main Folders`;
    case 'land':
      return `Land ${which} Now`;
    case 'archive':
      return 'Archive All';
    default:
      return `${own} ${which}`;
  }
}

/** A shared step as the button that opens the menu names it: `#` is how many can take it now. A step not here has no short way to say it. */
const PICK_WORDS: Partial<Record<BranchStepId, string>> = {
  merge: 'Merge #',
  merge_push: 'Merge and Push #',
  merge_pr: 'Merge #',
  merge_admin: 'Merge #',
  merge_auto: 'Merge # When Ready',
  merge_claude: 'Resolve Conflicts in #',
  resolve_pr: 'Resolve Conflicts in #',
  fix_checks: 'Fix Checks in #',
  rerun_checks: 'Re-run Checks in #',
  commit: 'Commit in #',
  checkin_pending: 'Check In #',
  land: 'Land #',
  push: 'Push #',
  pr: 'Create # PRs',
  open_pr: 'Open # PRs',
  mark_ready: 'Mark # Ready',
  update_branch: 'Update # Branches',
  update_main: 'Update # Main Folders',
  review_claude: 'Review #',
  finish: 'Finish #',
  archive: 'Archive #',
  delete: 'Delete #',
};

/**
 * What the button says when it only opens the menu: "Merge 3…", "Merge 2 of 3…" while one can't yet,
 * "3 Next Steps" when they differ. The … says that a click takes no step by itself. Words longer than `letters`
 * fall back to the number.
 */
export function pickLabel({ count, shared }: Extract<SeveralNext, { kind: 'pick' }>, letters = Infinity): string {
  const words = shared && PICK_WORDS[shared.step.id];
  const n = !words || shared.ids.length === shared.total ? String(count) : `${shared.ids.length} of ${shared.total}`;
  const full = words ? `${words.replace('#', n)}…` : count === 1 ? 'Next Step' : `${count} Next Steps`;
  return full.length > letters ? n : full;
}
