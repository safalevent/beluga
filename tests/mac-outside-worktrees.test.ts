import { describe, expect, it } from 'vitest';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { isOutside, outsideOf } from '../packages/mac/src/layout/outside-model.js';
import { asksBeforeWork } from '../packages/mac/src/lib/work-asked.js';

/** Worktrees made outside Beluga in the Mac sidebar (packages/mac/src/layout/outside-model.ts), and what asks before it starts work. */

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w', projectRoot: '/p', name: 'w', path: '/Users/k/code/w', kind: 'worktree', branch: 'w', base: 'origin/main',
  createdAt: 0, projectId: 'p1', external: true, ...over,
});

describe('worktrees made outside Beluga', () => {
  it('are the external, live worktrees: not Beluga’s own, chats, the main folder or archived ones', () => {
    const p: Project = {
      id: 'p1', name: 'app', root: '/p', base: 'origin/main',
      workspaces: [ws({ id: 'mine', external: false }), ws({ id: 'main', kind: 'main', external: false }), ws({ id: 'chat', kind: 'chat', external: false }), ws({ id: 'old', archived: true }), ws({ id: 'madrid' })],
    };
    expect(outsideOf(p).map((w) => w.id)).toEqual(['madrid']);
    expect(isOutside(ws({ external: false }))).toBe(false);
  });
});

describe('work that asks first', () => {
  it('is everything that starts Claude or changes git; opening, running and showing things just happen', () => {
    for (const a of ['review_claude', 'commit', 'merge', 'merge_claude', 'compact', 'fix_checks']) expect(asksBeforeWork(a)).toBe(true);
    // Run is fine as is; PR, Fork, Archive and Hand Off open their own sheet or alert.
    for (const a of ['run', 'stop_run', 'finder', 'pr', 'fork', 'archive', 'delete', 'handoff', 'share', 'setup', 'restore']) expect(asksBeforeWork(a)).toBe(false);
  });
});
