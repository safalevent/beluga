import { type Issue, isStartable } from '@beluga/core/board/model.js';

/** How many tasks the list under the Name field shows at most. */
const MAX_MATCHES = 6;

/** A task the Name field can offer: its key and title. */
export interface TaskPick {
  readonly key: string;
  readonly title: string;
}

/**
 * The project's tasks that match what's typed ("login", "BLG-12", "12"): open ones only, not in
 * the Archive. The task with that key comes first, then the newest.
 */
export function matchTasks(issues: readonly Issue[], projectId: string, typed: string): TaskPick[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  // 2: the key itself ("BLG-12", "12"); 1: the start of a key ("BLG-1"); 0: not the key.
  const keyRank = (i: Issue): number => {
    const key = i.key.toLowerCase();
    if (key === q || key.endsWith(`-${q}`)) return 2;
    return key.startsWith(q) ? 1 : 0;
  };
  return issues
    .filter((i) => i.projectId === projectId && isStartable(i))
    .filter((i) => keyRank(i) > 0 || i.title.toLowerCase().includes(q))
    .sort((a, b) => keyRank(b) - keyRank(a) || b.number - a.number)
    .slice(0, MAX_MATCHES)
    .map((i) => ({ key: i.key, title: i.title }));
}
