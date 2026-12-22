import { describe, expect, it } from 'vitest';
import { type PutAwayDeps, putAwayFor } from '../src/core/chat-links/put-away.js';
import { initialState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** An agent puts away any chat of yours, also one its own chat did not start (BLG-1720). */

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: '/work/app', name: id, path: `/work/wt/${id}`, kind: 'worktree', branch: `beluga/${id}`, createdAt: 1, external: false, ...over }) as Workspace;
const threadOf = (parent: string) => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 'x', startedAt: 1, owed: [] }) as Workspace['thread'];

function setup(over: Partial<PutAwayDeps> = {}, log: unknown[] = []) {
  const done: string[] = [];
  let all = [ws('main', { kind: 'main' }), ws('here'), ws('board-task'), ws('old', { archived: true }), ws('parent'), ws('child', { thread: threadOf('parent') })];
  const set = (id: string, archived: boolean): void => void (all = all.map((w) => (w.id === id ? { ...w, archived } : w)));
  const deps: PutAwayDeps = {
    state: () => ({ ...initialState('room'), selfId: 'me', projectsLoaded: true, log: log as never, projects: [{ id: 'p1', name: 'app', root: '/work/app', base: 'main', workspaces: all } as Project] }),
    selfId: () => 'me',
    archive: async (id) => (done.push(`archive ${id}`), set(id, true), true),
    restore: async (id) => (done.push(`restore ${id}`), set(id, false)),
    remove: async (id, told) => (done.push(`remove ${id} [${told.join()}]`), true),
    deleteLoss: async () => ({ files: 0, unpushed: 0 }),
    ...over,
  };
  return { done, tools: (here = 'ws:here') => putAwayFor(here, deps) };
}

describe('putting away a chat this one did not start', () => {
  it('archives it and brings it back, by id or name', async () => {
    const t = setup();
    expect(await t.tools().archive('board-task', {})).toMatch(/Archived "board-task"/);
    expect(await t.tools().restore('worktree:board-task')).toMatch(/Restored/);
    expect(await t.tools().archive('old', {})).toMatch(/already/);
    expect(t.done).toEqual(['archive board-task', 'restore board-task']);
  });

  it('a delete that loses work, in it or in a thread under it, needs discard', async () => {
    const t = setup({ deleteLoss: async (id) => ({ files: id === 'child' ? 2 : 0, unpushed: 0 }) });
    await expect(t.tools().remove('parent', {})).rejects.toThrow(/"child" has 2 uncommitted files/);
    expect(t.done).toEqual([]);
    await t.tools().remove('parent', { discard: true });
    expect(t.done).toEqual(['remove parent [child]']);
    const unknown = setup({ deleteLoss: async () => Promise.reject(new Error('git')) });
    await expect(unknown.tools().remove('board-task', {})).rejects.toThrow(/could not check/);
  });

  it('never its own chat or one above it, and never a main folder', async () => {
    const t = setup();
    await expect(t.tools().archive('here', {})).rejects.toThrow(/stop this turn/);
    await expect(t.tools('ws:child').remove('parent', { discard: true, stop: true })).rejects.toThrow(/stop this turn/);
    await expect(t.tools().archive('main', {})).rejects.toThrow(/main folder/);
    await expect(t.tools().archive('nope', {})).rejects.toThrow(/list_chats/);
    expect(t.done).toEqual([]);
  });

  it('one at work stays unless stop', async () => {
    const t = setup({}, [{ id: 'l1', type: 'agent', owner: 'me', channel: 'ws:board-task', status: 'started', requestId: 'r', ts: 1 }]);
    await expect(t.tools().archive('board-task', {})).rejects.toThrow(/still works/);
    expect(await t.tools().archive('board-task', { stop: true })).toMatch(/Archived/);
  });

  it('on a factory, one item the member may not touch refuses the whole family', async () => {
    const t = setup({ refuses: (_m, id) => (id === 'child' ? 'Not yours' : undefined) });
    await expect(t.tools().archive('parent', {})).rejects.toThrow('Not yours');
    expect(t.done).toEqual([]);
    expect(await t.tools().archive('board-task', {})).toMatch(/Archived/);
  });
});
