import { describe, expect, it } from 'vitest';
import { putAwayIdOf } from '../src/core/threads/whole-chat.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';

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

const works = ws('works', { chat: 'top' });
const hand = ws('hand', { external: true, inChat: 'top' });
const task = ws('task', { startedInChat: 'ws:top' });
const kid = ws('kid', { thread: thread('top') });

describe('worktrees under their chat', () => {
  it('Archive and Delete on a chat’s last live worktree take the whole chat; on one of several, or with the chat archived, that one', () => {
    const at = (...list: Workspace[]) => putAwayIdOf(state(list).projects, 'works');
    expect(at(chat('top'), works)).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top', archived: true }))).toBe('top');
    expect(at(chat('top'), works, ws('second', { chat: 'top' }))).toBe('works');
    expect(at(chat('top', { archived: true }), works)).toBe('works');
  });
});
