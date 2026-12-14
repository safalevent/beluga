import type { Activity, Issue } from '../board/model.js';
import type { Born } from './crdt.js';

/**
 * Which lines of a task's activity travel to teammates (BLG-1306). A line every Mac writes for
 * itself is never sent: a parent following its sub-tasks ("all 3 sub-tasks are in review or done:
 * moved this from In Progress to In Review") and sub-tasks going Done with their parent happen on
 * each teammate's Mac as the sub-tasks' changes arrive, so sending them only doubled every line
 * (2,711 duplicates on one team's board). "created" isn't sent either: the task's `born` says the
 * same, and the Mac that takes the task in writes it from that.
 */

/** Activity that never travels: it names worktrees, plans, proof files or other trackers that are this Mac's own. */
export const LOCAL_ACTS: ReadonlySet<Activity['kind']> = new Set(['worktree', 'plan', 'proof', 'project', 'private']);

const FOLLOWED = /^(its sub-task is|all \d+ sub-tasks are|a sub-task is) [^:]{1,80}: moved this from /;
const CASCADED = /^done with its parent [\w-]{1,40}: moved this from /;

/** A move Beluga made for a parent following its sub-tasks, or for a sub-task going Done with its parent. */
export function derived(a: Pick<Activity, 'kind' | 'by' | 'text'>): boolean {
  return a.kind === 'status' && a.by.kind === 'beluga' && (FOLLOWED.test(a.text) || CASCADED.test(a.text));
}

/** Whether a line goes to teammates (and is kept in the team's copy). */
export const shared = (a: Activity): boolean => !LOCAL_ACTS.has(a.kind) && a.kind !== 'created' && !derived(a);

/** The "created" line of a teammate's task, written from its `born` (the same on every Mac that takes it in). */
export function createdLine(taskId: string, born: Born, github?: Issue['github'] | null): Activity {
  const text =
    born.origin === 'worktree'
      ? 'opened this task for a new worktree'
      : born.origin === 'plan'
        ? 'created this task from a plan'
        : born.origin === 'sync'
          ? 'brought this task over'
          : born.origin === 'github' && github
            ? `made this task from GitHub issue #${github.number}`
            : 'created this task';
  return { id: `a_born_${taskId}`.slice(0, 40), at: born.at, by: born.by, kind: 'created', text };
}
