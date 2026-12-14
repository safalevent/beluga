import { type BoardState, type Issue, byRank, isOpen } from '@beluga/core/board/model.js';

/**
 * The board's tasks by id and by parent, built once per list of tasks. Every card reads its epic,
 * sub-tasks and blockers through store selectors that run on each store change: a scan of every
 * task per read made a big board cost (cards × tasks) on every change. The client store never
 * changes a list in place (each change is a new array), so the list itself is the cache key.
 */
interface BoardIndex {
  readonly byId: ReadonlyMap<string, Issue>;
  readonly kids: ReadonlyMap<string, readonly Issue[]>;
}

const NONE: readonly Issue[] = [];
const cache = new WeakMap<readonly Issue[], BoardIndex>();

function indexOf(issues: readonly Issue[]): BoardIndex {
  const hit = cache.get(issues);
  if (hit) return hit;
  const byId = new Map(issues.map((i) => [i.id, i] as const));
  const kids = new Map<string, Issue[]>();
  for (const i of issues) if (i.parent) kids.set(i.parent, [...(kids.get(i.parent) ?? []), i]);
  const index: BoardIndex = { byId, kids: new Map([...kids].map(([id, list]) => [id, [...list].sort(byRank)] as const)) };
  cache.set(issues, index);
  return index;
}

type Board = Pick<BoardState, 'issues'>;

export const issueAt = (board: Board, id: string): Issue | undefined => indexOf(board.issues).byId.get(id);

/** Its sub-tasks, by rank (as childrenOf). */
export const kidsOf = (board: Board, issue: Pick<Issue, 'id'>): readonly Issue[] => indexOf(board.issues).kids.get(issue.id) ?? NONE;

/** An epic: a task with sub-tasks (as isEpic). */
export const hasKids = (board: Board, issue: Pick<Issue, 'id'>): boolean => kidsOf(board, issue).length > 0;

/** Sub-tasks done out of all of them, canceled ones left out (as progressOf). */
export function doneOf(board: Board, issue: Pick<Issue, 'id'>): { readonly done: number; readonly total: number } {
  const kids = kidsOf(board, issue).filter((i) => i.status !== 'canceled');
  return { done: kids.filter((i) => i.status === 'done').length, total: kids.length };
}

/** The open tasks it waits on (as openBlockers). */
export const blockersOf = (board: Board, issue: Pick<Issue, 'blockedBy'>): Issue[] =>
  issue.blockedBy.map((id) => issueAt(board, id)).filter((i): i is Issue => Boolean(i && isOpen(i.status)));
