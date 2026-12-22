import { describe, expect, it } from 'vitest';
import type { Action, AppState } from '../src/core/store.js';
import { NO_SENTINEL, type RunSummary, type Sentinel } from '../src/core/sentinel/model.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { runChatOf, sentinelPlace, sidebarModeOf } from '../packages/mac/src/layout/places-model.js';

/** The sidebar's bar of places and its rows' second line (packages/mac/src/layout/places-model.ts, second-line.ts). */

const ws = (over: Partial<Workspace>): Workspace => ({ id: 'w', projectRoot: '/p', name: 'w', path: '/wt/w', kind: 'worktree', branch: 'b', base: 'origin/main', createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over });
const api: Project = { id: 'p1', name: 'api', root: '/p', base: 'origin/main', workspaces: [ws({ id: 'auth', name: 'add-auth' })] };
const chats: Project = { id: 'chats', name: 'Chats', root: '', base: '', workspaces: [ws({ id: 'brief', name: 'Morning brief', kind: 'chat', projectId: 'chats' })] };
const apply = (s: AppState, ...actions: Action[]): AppState => actions.reduce<AppState>((st, a) => reduceApp(st, a), s);
const base = (): AppState => apply(initialAppState('room'), { type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [chats, api] });

const item = (id: string, name: string, over: Partial<Sentinel> = {}): Sentinel => ({ id, name, icon: 'bell', trigger: { type: 'manual' }, steps: [{ type: 'notify', id: `${id}-n`, title: 'x', importance: 'normal' }], paused: false, createdAt: 1, updatedAt: 1, ...over }) as unknown as Sentinel;
const run = (id: string, sentinelId: string, state: RunSummary['state'], startedAt: number, over: Partial<RunSummary> = {}): RunSummary => ({ id, sentinelId, state, startedAt, by: 'you', trigger: { kind: 'manual' }, steps: [], ...over }) as unknown as RunSummary;
const watching = (items: Sentinel[], runs: RunSummary[]): AppState => ({ ...base(), sentinel: { ...NO_SENTINEL, enabled: true, items, runs } });

describe('the Sentinel place says what the rows under it said', () => {
  const brief = item('a', 'Morning brief');
  const deps = item('b', 'Update deps');
  it('marks one that waits for you first, then a failure, then a run going, and names it', () => {
    const live = run('r1', 'a', 'running', 3);
    const failed = run('r2', 'b', 'failed', 2);
    expect(sentinelPlace(watching([brief], [live]))).toMatchObject({ mark: 'live', tip: expect.stringContaining('Morning brief') });
    expect(sentinelPlace(watching([brief, deps], [live, failed]))).toMatchObject({ mark: 'problem', tip: expect.stringContaining('Update deps') });
    expect(sentinelPlace(watching([brief, deps], [run('r3', 'a', 'needs-you', 4), failed]))).toMatchObject({ mark: 'needs', tip: expect.stringContaining('Morning brief') });
  });
});

describe('the sidebar shows what the picked tile is for', () => {
  it('reads a saved mode back, and falls back to Chats for anything else', () => {
    expect(sidebarModeOf('sentinel')).toBe('sentinel');
    expect(sidebarModeOf('overview')).toBe('chats');
    expect(sidebarModeOf(undefined)).toBe('chats');
  });
});

describe('Sentinel’s sidebar: its runs under each sentinel', () => {
  it('opens a run’s chat, but not one that was put away', () => {
    expect(runChatOf(run('r', 'a', 'done', 1, { channel: 'ws:brief' }))).toBe('ws:brief');
    expect(runChatOf(run('r', 'a', 'done', 1, { channel: 'ws:brief', putAway: true }))).toBeUndefined();
  });
});
