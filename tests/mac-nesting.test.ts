import { describe, expect, it } from 'vitest';
import { putAwayIdOf } from '../src/core/threads/whole-chat.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { hasOwnRow, nestingOf } from '../packages/mac/src/layout/nesting.js';

/** Which worktrees the sidebar draws under a chat, and that none is ever left with no row. */

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectRoot: '/api', name: id, path: `/wt/${id}`, kind: 'worktree', createdAt: 1, projectId: 'api', external: false, ...over });
const chat = (id: string, over: Partial<Workspace> = {}): Workspace => ws(id, { kind: 'chat', projectId: 'web', ...over });
const thread = (parent: string): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 't', startedAt: 1, owed: [] });
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const state = (list: readonly Workspace[], prefs: { agentThreads?: boolean; chatCategories?: boolean } = {}): AppState =>
  apply(
    initialAppState('room'),
    { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } },
    { type: 'projects', projects: ['chats', 'web', 'api'].map((id) => ({ id, name: id, root: id === 'chats' ? '' : `/${id}`, base: '', workspaces: list.filter((w) => w.projectId === id) })) },
    { type: 'prefs', prefs: { agentThreads: false, chatCategories: false, ...prefs } },
  );
const under = (s: AppState) => Object.fromEntries(nestingOf(s).under);

const works = ws('works', { chat: 'top' });
const hand = ws('hand', { external: true, inChat: 'top' });
const task = ws('task', { startedInChat: 'ws:top' });
const kid = ws('kid', { thread: thread('top') });
const all = [works, hand, task, kid];

describe('worktrees under their chat', () => {
  it('one that is part of a chat has no row, also when the chat is in a flat list or filtered out, and what it started moves up to the chat', () => {
    const list = [chat('top', { projectId: 'chats' }), works, hand, ws('deep', { startedInChat: 'ws:works' })];
    for (const chatCategories of [false, true]) {
      const nesting = nestingOf(state(list, { chatCategories }));
      for (const id of ['works', 'hand']) expect(hasOwnRow(nesting, id, () => false)).toBe(false);
    }
    expect(under(state(list))).toEqual({ deep: 'top' });
    // Its chat gone or archived: the row comes back, so it is never out of reach.
    for (const tops of [[], [chat('top', { archived: true })]]) expect(hasOwnRow(nestingOf(state([...tops, works])), 'works')).toBe(true);
  });

  it('a chat of no project is listed in the one project it works in; in none when it works in several, or in none', () => {
    const loose = chat('top', { projectId: 'chats', worktrees: ['works', 'second'] });
    const also = (...list: Workspace[]) => Object.fromEntries(nestingOf(state(list, { chatCategories: true })).alsoIn);
    expect(also(loose)).toEqual({});
    expect(also(loose, works, ws('second', { chat: 'top' }))).toEqual({ top: 'api' });
    expect(also(loose, works, ws('second', { chat: 'top', projectId: 'web' }))).toEqual({});
    // The other worktree archived: one project again. A project's own chat has its row there already.
    expect(also(loose, works, ws('second', { chat: 'top', projectId: 'web', archived: true }))).toEqual({ top: 'api' });
    expect(also({ ...loose, projectId: 'web' }, works)).toEqual({});
  });

  it('Archive and Delete on a chat’s last live worktree take the whole chat; on one of several, or with the chat archived, that one', () => {
    const at = (...list: Workspace[]) => putAwayIdOf(state(list).projects, 'works');
    expect(at(chat('top'), works)).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top', archived: true }))).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top' }))).toBe('works');
    expect(at(chat('top', { archived: true }), works)).toBe('works');
  });

  it('one a thread started is under the thread’s chat while the thread is only a line', () => {
    const list = [chat('top'), kid, ws('deep', { startedInChat: 'ws:kid' })];
    expect(under(state(list, { agentThreads: true }))).toEqual({ deep: 'top' });
    expect(under(state(list))).toEqual({ kid: 'top', deep: 'kid' });
  });

  it('keeps its own row when no chat’s row is there to sit under', () => {
    for (const tops of [[], [chat('top', { archived: true })], [chat('top', { kind: 'main' })]]) expect(under(state([...tops, ...all]))).toEqual({});
    expect(under(state([ws('a', { startedInChat: 'ws:b' }), ws('b', { startedInChat: 'ws:a' })]))).toEqual({});
    // The categories list the chats of no project flat.
    const loose = [chat('top', { projectId: 'chats' }), ...all];
    expect(Object.keys(under(state(loose)))).toHaveLength(2);
    expect(under(state(loose, { chatCategories: true }))).toEqual({});
    // A filter that hides the chat gives the worktree its row back.
    const nesting = nestingOf(state([chat('top'), task]));
    expect(hasOwnRow(nesting, 'task')).toBe(false);
    expect(hasOwnRow(nesting, 'task', (c) => c !== 'ws:top')).toBe(true);
  });
});
