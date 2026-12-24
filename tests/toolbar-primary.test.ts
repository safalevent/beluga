import { describe, expect, it } from 'vitest';
import type { AppState } from '../src/core/store.js';
import type { PullRequest } from '../src/core/work-store.js';
import { initialAppState, reduceApp } from '../src/client/screen.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import type { BranchState } from '../src/core/branch-state.js';

/**
 * The toolbar's main button when the branch has no steps of its own: never a stale or bare
 * "Resolve" (BLG-753). It reads the PR's blocker the way the branch control does.
 */

/** The Mac's toolbar model, through a variable: the root typecheck can't follow the Mac app's @beluga paths (its own tsc checks the file). */
const MODULE = '../packages/mac/src/layout/toolbar-actions.js';
interface ToolAction { readonly id: string; readonly label: string; readonly hint: string; readonly icon: string; readonly action: string; readonly tone?: string }
interface Toolbar {
  toolbarActions: (state: AppState, ws: Workspace) => { readonly primary?: ToolAction; readonly branch?: BranchState; readonly more: readonly (readonly ToolAction[])[] };
}
const { toolbarActions } = (await import(MODULE)) as Toolbar;

const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: 'w1', projectRoot: '/p', projectId: 'p1', name: 'fix-ci', path: '/wt/w1', kind: 'worktree', createdAt: 1, branch: 'beluga/fix-ci', base: 'origin/main', external: false, status: { changed: 0, ahead: 2, behind: 0 }, ...over });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 366, url: 'https://github.com/o/r/pull/366', state: 'OPEN', title: 't', draft: false, checks: 'passing', ...over });
const stateWith = (w: Workspace, p?: PullRequest): AppState => {
  const project: Project = { id: 'p1', name: 'api', root: '/p', base: 'origin/main', workspaces: [w] };
  const s = [{ type: 'welcome', self: { peerId: 'me', name: 'kay', agent: true, shares: [] } }, { type: 'projects', projects: [project] }, ...(p ? [{ type: 'pr', id: w.id, pr: p }] : [])].reduce<AppState>((st, a) => reduceApp(st, a as never), initialAppState('room'));
  return { ...s, gh: true };
};

describe('pickPrimary: a PR’s next step', () => {
  it('BLG-840: commits its open PR doesn’t have lead as “Push 3 Commits to PR #398”, never a bare “PR #398”', () => {
    const behind = ws({ status: { changed: 0, ahead: 11, behind: 0, unpushed: 3 } });
    const t = toolbarActions(stateWith(behind, pr({ number: 398 })), behind);
    expect(t.primary).toBeUndefined();
    expect(t.branch?.label).toBe('3 commits not on PR');
    expect(t.branch?.pr?.number).toBe(398);
    expect(t.branch?.steps.map((s) => s.label)).toEqual(['Push 3 Commits to PR #398', 'Push and Merge When Ready', 'Open PR #398']);
    // No step merges it as it is.
    expect(t.branch?.steps.some((s) => s.id === 'merge_pr' || s.id === 'merge_admin')).toBe(false);
    // Pushed: the PR is ready to merge again.
    const pushed = ws({ status: { changed: 0, ahead: 11, behind: 0 } });
    expect(toolbarActions(stateWith(pushed, pr({ number: 398 })), pushed).branch?.steps[0]).toMatchObject({ id: 'merge_pr', label: 'Squash and Merge' });
  });
});

describe('what Run starts in a chat', () => {
  it('is the worktree it works in, but a run of its own that still goes is the one to stop', async () => {
    const PANEL = '../packages/mac/src/lib/panel.js';
    const { runTargetOf } = (await import(PANEL)) as { runTargetOf: (state: AppState, ws: Workspace) => Workspace };
    const chat = ws({ id: 'c1', kind: 'chat', path: '/p', worktrees: ['w1'] });
    const tree = ws({ chat: 'c1' });
    const base = stateWith(chat);
    const state: AppState = { ...base, projects: [{ ...base.projects[0]!, workspaces: [chat, tree] }] };
    expect(runTargetOf(state, chat).id).toBe('w1');
    const going: AppState = { ...state, terminals: { 'c1:run': 'npm run dev' } };
    expect(runTargetOf(going, chat).id).toBe('c1');
    expect(runTargetOf({ ...going, termExits: { 'c1:run': 0 } }, chat).id).toBe('w1');
  });
});
