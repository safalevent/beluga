import { describe, expect, it } from 'vitest';
import type { CcAgent, CcSession } from '../src/core/claude-code/model.js';
import { initialState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { hasRowsInside } from '../packages/mac/src/layout/project-rows.js';

/** A project's fold arrow shows only when unfolding it would show something. */
describe('what a project has inside', () => {
  const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectRoot: '/r', name: id, path: `/r/${id}`, kind: 'worktree', createdAt: 0, projectId: 'p', external: false, ...over });
  const main = ws('main', { kind: 'main', path: '/r' });
  const project = (...workspaces: Workspace[]): Project => ({ id: 'p', name: 'p', root: '/r', base: 'main', workspaces: [main, ...workspaces] });
  const agent = (id: string, extra: Partial<CcAgent> = {}): CcAgent => ({ id, description: id, type: 'general-purpose', background: true, status: 'finished', startedAt: 1, lastAt: 2, steps: 1, ...extra });
  const session = (agents: CcAgent[], workspaceId: string): CcSession => ({ id: 's', title: 's', cwd: '/r', status: 'idle', lastAt: 1, steps: 1, agents, own: true, workspaceId });

  const hasRows = (p: Project, sessions: readonly CcSession[]): boolean => hasRowsInside({ ...initialState('room'), projects: [p] }, p, sessions);

  it('nothing: just the main folder, or only archived work', () => {
    expect(hasRows(project(), [])).toBe(false);
    expect(hasRows(project(ws('old', { archived: true })), [])).toBe(false);
  });

  it('its worktrees and chats, worktrees made outside Beluga', () => {
    expect(hasRows(project(ws('feature')), [])).toBe(true);
    expect(hasRows(project(ws('chat', { kind: 'chat' as Workspace['kind'] })), [])).toBe(true);
    expect(hasRows(project(ws('theirs', { external: true, path: '/elsewhere/theirs' })), [])).toBe(true);
  });

  it('sub-agents started in the main folder; an old sub-agent worktree on its own is nothing to show', () => {
    expect(hasRows(project(), [session([agent('a1')], 'main')])).toBe(true);
    expect(hasRows(project(ws('agent-x', { external: true, path: '/r/.claude/worktrees/agent-x' })), [])).toBe(false);
  });
});
