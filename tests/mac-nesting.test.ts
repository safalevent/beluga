import { describe, expect, it } from 'vitest';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Action, AppState } from '../src/core/store.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { projectTally } from '../packages/mac/src/layout/attention-model.js';
import { hasOwnRow, nestingOf } from '../packages/mac/src/layout/nesting.js';
import { hasRowsInside } from '../packages/mac/src/layout/project-rows.js';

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
  it('every kind, with threads off; with threads on, a thread has its line there instead', () => {
    expect(under(state([chat('top'), ...all]))).toEqual({ works: 'top', hand: 'top', task: 'top', kid: 'top' });
    expect(under(state([chat('top'), ...all], { agentThreads: true }))).toEqual({ works: 'top', hand: 'top', task: 'top' });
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
    expect(Object.keys(under(state(loose)))).toHaveLength(4);
    expect(under(state(loose, { chatCategories: true }))).toEqual({});
    // A filter that hides the chat gives the worktree its row back.
    const nesting = nestingOf(state([chat('top'), task]));
    expect(hasOwnRow(nesting, 'task')).toBe(false);
    expect(hasOwnRow(nesting, 'task', (c) => c !== 'ws:top')).toBe(true);
  });

  it('a chat put off till later doesn’t take along a task it started', () => {
    const s = apply(state([chat('top'), works, task]), { type: 'triage_set', channel: 'ws:top', record: { snoozed: { at: 1, until: Date.now() + 3_600_000, seen: [] } } } as never);
    expect(under(s)).toEqual({ works: 'top' });
  });

  it('counts in the project its row is in', () => {
    const s = apply(state([chat('top'), task]), { type: 'question_add', question: { qid: 'q', channel: 'ws:task', question: { kind: 'choice' } } } as never);
    const [, web, api] = s.projects;
    expect(projectTally(s, web!).needs).toBe(1);
    expect(projectTally(s, api!).needs).toBe(0);
    expect(hasRowsInside(s, api!, [])).toBe(false);
  });
});
