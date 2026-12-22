import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { type ScreenAction, initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { conversationEntries } from '../packages/mac/src/layout/attention-model.js';
import { NO_FILTER, type ChatFilter, entryFacts, filterView, passes } from '../packages/mac/src/layout/chat-filter.js';

/** The sidebar's chat filter (packages/mac/src/layout/chat-filter.ts): what each row is, and which rows pass. */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'b', base: 'origin/main', createdAt: 1, projectId: 'api', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over });
const api: Project = {
  id: 'api', name: 'api', root: '/p', base: 'origin/main',
  workspaces: [
    ws({ id: 'main', name: 'main', kind: 'main' }),
    ws({ id: 'auth', name: 'add-auth' }),
    ws({ id: 'ask', name: 'How do deploys work?', kind: 'chat' }),
    ws({ id: 'codex', name: 'codex-fix', agent: { runtime: 'codex', label: 'Codex', model: 'gpt-5.5' } }),
    ws({ id: 'mcp', name: 'from-cursor', startedByAgent: { id: 'g', name: 'Cursor' } }),
    ws({ id: 'handed', name: 'from-bob', handedFrom: 'bob' }),
    ws({ id: 'asked', name: 'for-mia', askedFrom: { chat: 'dm:mia', by: { id: 'mia', name: 'mia' } } }),
  ],
};
const chats: Project = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [ws({ id: 'loose', name: 'Pricing notes', kind: 'chat', projectId: 'chats', model: 'claude-sonnet-5-5' })] };
const apply = (s: AppState, ...actions: Array<Action | ScreenAction>): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState => apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [chats, api] }, { type: 'view', view: { kind: 'overview' } });
const names = (s: AppState, f: Partial<ChatFilter>): string[] =>
  conversationEntries(s)
    .filter((e) => passes({ ...NO_FILTER, ...f }, entryFacts(s, e)))
    .map((e) => e.name);

describe('which rows pass', () => {
  it('takes any option of a group, and needs every group', () => {
    expect(names(base(), { type: ['chat', 'question'] }).sort()).toEqual(['How do deploys work?', 'Pricing notes']);
    expect(names(base(), { type: ['chat', 'question'], project: ['api'] })).toEqual(['How do deploys work?']);
    expect(names(base(), { started: ['friend', 'agent'] }).sort()).toEqual(['for-mia', 'from-bob', 'from-cursor']);
  });
});

describe('what the sidebar shows', () => {
  it('the rows that pass and their projects; the chat you are in always', () => {
    const s = apply(base(), { type: 'view', view: { kind: 'workspace', id: 'auth', tab: 'chat' } });
    const v = filterView(s, { ...NO_FILTER, type: ['chat'] });
    expect([...v.channels].sort()).toEqual(['ws:auth', 'ws:loose']);
    expect([...v.projects].sort()).toEqual(['', 'api']);
    // Only the open one: nothing else matches.
    expect(filterView(s, { ...NO_FILTER, type: ['plan'] }).matches).toBe(0);
    expect(filterView(s, { ...NO_FILTER, type: ['chat'] }).matches).toBe(1);
  });
});
