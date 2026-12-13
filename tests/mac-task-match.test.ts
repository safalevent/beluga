import { describe, expect, it } from 'vitest';
import type { Issue } from '../src/core/board/model.js';
import { matchTasks } from '../packages/mac/src/chat/task-match.js';

const issue = (number: number, title: string, more: Partial<Issue> = {}): Issue => ({ id: `i${number}`, key: `BLG-${number}`, number, title, projectId: 'p', status: 'todo', ...more }) as Issue;

describe('the new worktree Name field finds tasks', () => {
  const issues = [issue(3, 'Login page'), issue(12, 'Fix login redirect'), issue(120, 'Docs'), issue(7, 'Old login', { status: 'done' }), issue(8, 'Login elsewhere', { projectId: 'q' }), issue(9, 'Archived login', { archivedAt: 1 } as Partial<Issue>)];

  it('by title: open tasks in this project only, newest first', () => {
    expect(matchTasks(issues, 'p', 'LOGIN').map((m) => m.key)).toEqual(['BLG-12', 'BLG-3']);
  });

  it('by key or number: the key match comes first', () => {
    expect(matchTasks(issues, 'p', '12').map((m) => m.key)).toEqual(['BLG-12']);
    expect(matchTasks(issues, 'p', 'blg-12')[0]).toEqual({ key: 'BLG-12', title: 'Fix login redirect' });
  });

  it('nothing typed: nothing offered', () => {
    expect(matchTasks(issues, 'p', '  ')).toEqual([]);
  });
});
