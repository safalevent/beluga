import { describe, expect, it } from 'vitest';
import { type BoardState, type Issue, childrenOf, isEpic, issueById, openBlockers, progressOf } from '../src/core/board/model.js';
import { blockersOf, doneOf, hasKids, issueAt, kidsOf } from '../packages/mac/src/tasks/board-index.js';

/** The cards' lookups on a big board: the same answers as the board model's, from an index built once per list. */

const task = (id: string, extra: Partial<Issue> = {}): Issue => ({ id, rank: 0, number: 0, status: 'todo', blockedBy: [], ...extra }) as unknown as Issue;

const issues: readonly Issue[] = [
  task('epic'),
  task('a', { parent: 'epic', status: 'done', rank: 2 }),
  task('b', { parent: 'epic', status: 'canceled', rank: 1 }),
  task('c', { parent: 'epic', rank: 0, blockedBy: ['a', 'epic', 'gone'] }),
  task('lone'),
];
const board = { issues } as unknown as BoardState;

describe('the board index', () => {
  it('answers as the board model does', () => {
    for (const i of issues) {
      expect(issueAt(board, i.id)).toBe(issueById(board, i.id));
      expect(kidsOf(board, i)).toEqual(childrenOf(board, i));
      expect(hasKids(board, i)).toBe(isEpic(board, i));
      expect(doneOf(board, i)).toEqual(progressOf(board, i));
      expect(blockersOf(board, i)).toEqual(openBlockers(board, i));
    }
    expect(kidsOf(board, task('epic')).map((i) => i.id)).toEqual(['c', 'b', 'a']);
    expect(doneOf(board, task('epic'))).toEqual({ done: 1, total: 2 });
  });

  it('builds again for a new list of tasks (the store never changes one in place)', () => {
    expect(hasKids(board, task('lone'))).toBe(false);
    const next = { issues: [...issues, task('d', { parent: 'lone' })] } as unknown as BoardState;
    expect(hasKids(next, task('lone'))).toBe(true);
    expect(hasKids(board, task('lone'))).toBe(false);
  });
});
