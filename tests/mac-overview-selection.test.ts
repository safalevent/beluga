import { describe, expect, it } from 'vitest';
import type { Project, Workspace } from '../src/workspaces/types.js';
import type { OverviewItem } from '../packages/mac/src/views/overview/overview-model.js';
import { NO_PICK, keepShown, needsUnpushedCheck, pickAll, pickable, rangePick, togglePick, unpushedLosses } from '../packages/mac/src/views/overview/overview-selection.js';

/** Picking several Overview rows and deleting them at once (packages/mac/src/views/overview/overview-selection.ts). */

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'klaud/w', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over,
});
const project: Project = { id: 'p1', name: 'api', root: '/p', base: 'origin/main', workspaces: [] };
const item = (over: Partial<Workspace>, extra: Partial<OverviewItem> = {}): OverviewItem => {
  const w = ws(over);
  return { ws: w, project, archived: w.archived === true, needs: false, ready: false, when: 1, rank: 4, ...extra };
};

const order = ['a', 'b', 'c', 'd', 'e'];

describe('Mac Overview selection: picking rows', () => {
  it('never picks a row that cannot be deleted, even inside a range', () => {
    const can = new Set(['a', 'b', 'd', 'e']);
    expect(rangePick(togglePick(NO_PICK, order, can, 'a'), order, can, 'e').ids).toEqual(['a', 'b', 'd', 'e']);
    expect(togglePick(NO_PICK, order, can, 'c')).toEqual({ anchor: 'c', ids: [] });
    expect(pickAll(order, can).ids).toEqual(['a', 'b', 'd', 'e']);
  });

  it('drops rows that left the list, and keeps the same pick when nothing left', () => {
    const pick = { anchor: 'b', ids: ['a', 'b', 'c'] };
    expect(keepShown(pick, order)).toBe(pick);
    expect(keepShown(pick, ['a', 'c'])).toEqual({ ids: ['a', 'c'] });
  });
});

describe('Mac Overview selection: what can be deleted', () => {
  it('worktrees and chats of Beluga’s, live or archived; not plans, ones being made, or another tool’s worktrees', () => {
    expect(pickable(item({}))).toBe(true);
    expect(pickable(item({ archived: true }))).toBe(true);
    expect(pickable(item({ kind: 'chat', branch: undefined }))).toBe(true);
    expect(pickable(item({ external: true }))).toBe(false);
    expect(pickable(item({ pending: true }))).toBe(false);
    expect(pickable(item({}, { plan: { plan: {} as never, title: 'Plan', unread: 0, tip: '' } }))).toBe(false);
  });

  it('checks only worktrees with a branch of Beluga’s for unpushed commits', () => {
    expect(needsUnpushedCheck(item({}))).toBe(true);
    expect(needsUnpushedCheck(item({ archived: true }))).toBe(true);
    expect(needsUnpushedCheck(item({ kind: 'chat', branch: undefined }))).toBe(false);
    expect(needsUnpushedCheck(item({ branch: undefined }))).toBe(false);
  });
});

describe('Mac Overview selection: the confirmation’s words', () => {
  it('lists the worktrees whose commits were never pushed', () => {
    const items = [item({ id: 'a', name: 'add-auth' }), item({ id: 'b', name: 'webhooks' }), item({ id: 'c', name: 'docs' })];
    const plans = new Map([
      ['a', { branch: 'klaud/add-auth', into: 'main', unpushed: 2, subjects: ['one', 'two'] }],
      ['b', null],
      ['c', { branch: 'klaud/docs', into: 'main', unpushed: 0, subjects: [] }],
    ]);
    expect(unpushedLosses(items, plans).map((l) => [l.name, l.plan.unpushed])).toEqual([['add-auth', 2]]);
  });
});
