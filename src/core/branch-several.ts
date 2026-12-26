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

export type SeveralNext =
  /** The same step in `ids`, out of `total` worktrees. */
  | { readonly kind: 'together'; readonly step: BranchStep; readonly ids: readonly string[]; readonly total: number }
  /** Only this one has something to do. */
  | { readonly kind: 'one'; readonly step: BranchStep; readonly id: string }
  /** `count` worktrees have a step and one click can't stand for them: pick in the menu. */
  | { readonly kind: 'pick'; readonly count: number }
  | { readonly kind: 'none' };

export function nextOfSeveral(worktrees: readonly WorktreeNext[]): SeveralNext {
  const withStep = worktrees.flatMap(({ id, step, waits }) => (step ? [{ id, step, waits: Boolean(waits) }] : []));
  const ready = withStep.filter((w) => !w.waits);
  const first = ready[0];
  if (!first) return withStep.length ? { kind: 'pick', count: withStep.length } : { kind: 'none' };
  const pick: SeveralNext = { kind: 'pick', count: withStep.length };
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
