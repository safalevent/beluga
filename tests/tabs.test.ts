import { describe, expect, it } from 'vitest';
import { type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import { globalShellDir } from '../src/core/workbench.js';
import { tabsModel } from '../src/ui/workspace-models.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const text = (lines: readonly (readonly { text: string }[])[]) => lines.map((l) => l.map((s) => s.text).join(''));
const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w1', projectRoot: '/p', name: 'a-rather-long-workspace-name', path: '/wt/x', kind: 'worktree', branch: 'klaud/x', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 0, ahead: 0, behind: 0 }, ...over,
});
const project: Project = { id: 'p1', name: 'app', root: '/p', base: 'origin/main', workspaces: [ws({}), ws({ id: 'w2', name: 'other' })] };
const base = (): AppState => reduce(initialState('room'), { type: 'projects', projects: [project] });

describe('what is new on each tab', () => {
  it('Chat keeps its unread count while you look at another tab', () => {
    let s = reduce(base(), { type: 'view', view: { kind: 'overview' } });
    s = reduce(s, { type: 'chat', id: '1', from: 'bob', text: 'hi', ts: 1, byAgent: false });
    s = reduce(s, { type: 'view', view: { kind: 'search' } });
    expect(s.unread.room).toBe(1);
    expect(text(tabsModel(s, 100).lines)[0]).toContain(' Chat 1 ');
    expect(reduce(s, { type: 'view', view: { kind: 'room' } }).unread.room).toBeUndefined();
  });
});

describe('global Terminal tab', () => {
  it("starts in the project you're working in, else the one klaud started in, else home", () => {
    const projects = [project, { ...project, id: 'p2', root: '/q', workspaces: [ws({ id: 'q1' })] }, { ...project, id: 'chats', root: '', workspaces: [ws({ id: 'c1' })] }];
    expect(globalShellDir(projects, ['w1', 'q1'], '/home/me', '/home/me')).toBe('/q');
    expect(globalShellDir(projects, ['q1', 'c1'], '/home/me', '/home/me')).toBe('/q');
    expect(globalShellDir(projects, [], '/p/src', '/home/me')).toBe('/p');
    expect(globalShellDir(projects, [], '/pother', '/home/me')).toBe('/home/me');
  });
});
