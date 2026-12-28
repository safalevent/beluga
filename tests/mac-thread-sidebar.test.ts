import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { snapshotOf } from '../packages/mac/src/machines/remote-work.js';

/** A thread has no row in the sidebar: its chat's row stands for it, whatever project it works in. */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', createdAt: 1, projectId: 'api', external: false, ...over });
const thread = (parent: string, over: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 't', startedAt: 1, owed: [], ...over });
const lead = ws({ id: 'lead', name: 'lead', kind: 'chat', projectId: 'chats', projectRoot: '' });
const kid = ws({ id: 'kid', name: 'kid', thread: thread('lead') });
const grand = ws({ id: 'grand', name: 'grand', thread: thread('kid') });
const hand = ws({ id: 'hand', name: 'hand', external: true, inChat: 'lead' });
const projects = (over: Partial<Workspace> = {}): Project[] => [
  { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [lead] },
  { id: 'api', name: 'api', root: '/p', base: 'origin/main', workspaces: [{ ...kid, ...over }, grand, hand] },
];
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const state = (threads = true, list = projects()): AppState =>
  apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: list }, { type: 'prefs', prefs: { chatCategories: true, agentThreads: threads } });

describe('what the sidebar lists', () => {
  it('another computer lists only the plans that run there, not one that moved away (BLG-1447)', () => {
    const plan = (id: string, over: object = {}) => ({ id, projectId: 'api', home: `ws:${id}`, status: 'active', runs: {}, activity: [], createdAt: 1, updatedAt: 1, paused: false, ...over });
    const s = apply(state(), { type: 'plans_init', state: { plans: [plan('pl_here'), plan('pl_gone', { movedTo: { name: 'Gaming PC', at: 2 } })] } } as never);
    expect(snapshotOf(s).plans.map((p) => p.id)).toEqual(['pl_here']);
  });
});
