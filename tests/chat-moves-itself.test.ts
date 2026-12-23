import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOVE_REASON, decideTool, denyReason } from '../src/agent/policy.js';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { Store, initialState } from '../src/core/store.js';
import { autoSettle } from '../src/core/triage/auto-settle.js';
import { type ScratchSweepInput, scratchSweep } from '../src/workspaces/scratch-projects.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { Board } from '../src/core/board/board.js';
import { selfControlFor } from '../src/core/chat-links/self-control.js';

/** A chat with no project moves itself into a worktree of a project before it changes files there. */

describe('a chat with no project, writing in a project', () => {
  const ctx = { cwd: '/chats/c1', roots: ['/chats/c1'], autoEdit: true, scope: 'full' as const, yourRun: true, movesFor: ['/work/app'] };

  it('may not change a project’s main folder: it is told to move into a worktree', () => {
    const edit = { file_path: '/work/app/src/a.ts', old_string: 'a', new_string: 'b' };
    expect(decideTool('Edit', edit, ctx)).toBe('deny');
    expect(denyReason('Edit', edit, ctx)).toBe(MOVE_REASON);
    expect(MOVE_REASON).toMatch(/work_in_project/);
  });

  it('still writes in its own folder', () => {
    expect(decideTool('Write', { file_path: '/chats/c1/notes.md', content: 'x' }, ctx)).not.toBe('deny');
  });
});

describe('the Mac tools after the move', () => {
  const ME = 'me';
  const make = () => {
    const store = new Store(initialState('room', 'auto'));
    store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
    store.dispatch({ type: 'prefs', prefs: { yourMacInChats: true } });
    const a = new MacAssistant({ store, dir: mkdtempSync(path.join(os.tmpdir(), 'beluga-move-')), selfId: () => ME, system: pretendSystem(), tidy: false });
    return { a, store };
  };
  const moved = (over: Partial<Workspace>): Workspace => ({ id: 'chat-a1', projectId: 'p1', projectRoot: '/work/app', name: 'x', path: mkdtempSync(path.join(os.tmpdir(), 'beluga-wt-')), kind: 'worktree', createdAt: 1, external: false, ...over }) as Workspace;
  const project = (ws: Workspace): Project => ({ id: 'p1', name: 'app', root: '/work/app', base: 'origin/main', workspaces: [ws] }) as Project;

  it('a chat with no project keeps them while it works in worktrees: it is still that chat', () => {
    const { a, store } = make();
    const chat = { id: 'chat-a1', projectId: 'chats', projectRoot: '', name: 'x', path: mkdtempSync(path.join(os.tmpdir(), 'beluga-chat-')), kind: 'chat', createdAt: 1, external: false, worktrees: ['wt-1'] } as unknown as Workspace;
    store.dispatch({ type: 'projects', projects: [{ id: 'chats', name: 'Chats', root: '', base: '', workspaces: [chat] } as Project, project(moved({ id: 'wt-1', chat: 'chat-a1' }))] });
    expect(a.forPlainChat('ws:chat-a1', ME)?.brief).toMatch(/work_in_project/);
    expect(a.forPlainChat('ws:wt-1', ME)).toBeUndefined();
    expect(a.forPlainChat('ws:chat-a1', 'someone-else')).toBeUndefined();
    a.stop();
  });
});

describe('a chat that works in worktrees', () => {
  const chat = { id: 'chat-a1', projectId: 'chats', projectRoot: '', name: 'Fix it', path: '/chats/chat-a1', kind: 'chat', createdAt: 1, external: false, worktrees: ['wt-1', 'wt-2'] } as unknown as Workspace;
  const wt = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: '/work/app', name: id, path: `/work/wt/${id}`, kind: 'worktree', branch: `beluga/${id}`, createdAt: 2, external: false, chat: 'chat-a1', ...over }) as Workspace;
  const state = (wts: Workspace[], prs: Record<string, unknown> = {}) => {
    const s = initialState('room', 'ask', { chatCategories: true, settleOnMerge: true });
    return { ...s, projects: [{ id: 'chats', name: 'Chats', root: '', base: '', workspaces: [chat] } as Project, { id: 'p1', name: 'app', root: '/work/app', base: 'origin/main', workspaces: wts } as Project], prs: prs as never, triage: { 'ws:chat-a1': { lastAt: 1 } } as never };
  };

  it('settles once every worktree is merged or archived, not before', () => {
    expect(autoSettle(state([wt('wt-1'), wt('wt-2')], { 'wt-1': { number: 4, state: 'MERGED' } }), 10)).toEqual([]);
    // One archived, the other still open: not yet.
    expect(autoSettle(state([wt('wt-1', { archived: true }), wt('wt-2')]), 10)).toEqual([]);
    expect(autoSettle(state([wt('wt-1'), wt('wt-2', { archived: true })], { 'wt-1': { number: 4, state: 'MERGED' } }), 10)).toEqual([{ key: 'ws:chat-a1', why: 'pr_merged', pr: 4 }]);
  });

  it('each worktree’s task: merging one makes its task Done, and archiving the other touches only that one', () => {
    const store = new Store({ ...state([wt('wt-1'), wt('wt-2')]) } as never);
    const board = new Board({ store, dir: null, projectName: () => 'app', now: () => 1_000_000, saveDelayMs: 0 });
    const me = { kind: 'person' as const, id: 'p-me', name: 'Kay' };
    const one = board.create({ projectId: 'p1', title: 'Fix the header', status: 'in_progress' }, me);
    const two = board.create({ projectId: 'p1', title: 'Fix the footer', status: 'in_progress' }, me);
    board.linkWorktree(one.key, 'wt-1', { branch: 'beluga/wt-1', name: 'wt-1' }, me);
    board.linkWorktree(two.key, 'wt-2', { branch: 'beluga/wt-2', name: 'wt-2' }, me);
    board.worktreeMerged('wt-1');
    expect(board.need(one.key).status).toBe('done');
    expect(board.need(two.key).status).toBe('in_progress');
    board.worktreeGone('wt-2', true, 'archived');
    expect(board.need(two.key).worktreeGone).toBe(true);
    expect(board.need(one.key)).toMatchObject({ status: 'done' });
    expect(board.need(one.key).worktreeGone).toBeUndefined();
  });

  it('merge_worktree with no ref merges the chat’s only open worktree, and asks which when it has two', async () => {
    const merged: string[] = [];
    const tools = (wts: Workspace[]) =>
      selfControlFor('ws:chat-a1', {
        state: () => state(wts) as never,
        selfId: () => 'me',
        merge: async (id) => {
          merged.push(id);
          return { ok: true } as never;
        },
        rename: async (_id, name) => name, setAutopilot: () => undefined,
        archive: async () => true,
        restore: async () => undefined,
        remove: async () => true,
        deleteLoss: async () => ({ files: 0, unpushed: 0 }),
      });
    await expect(tools([wt('wt-1'), wt('wt-2')]).merge(undefined, {})).rejects.toThrow(/wt-1.*wt-2|wt-2.*wt-1/);
    expect(merged).toEqual([]);
    expect(await tools([wt('wt-1', { archived: true }), wt('wt-2')]).merge(undefined, {})).toMatch(/Merged beluga\/wt-2/);
    expect(merged).toEqual(['wt-2']);
  });
});

describe('unused scratch projects', () => {
  const DAY = 86_400_000;
  const entry = (over: Partial<ScratchSweepInput>): ScratchSweepInput => ({ root: '/s/a', at: 0, lastActive: 0, hasRemote: false, unpushed: false, inScratchHome: true, ...over });

  it('archive after 30 days with nothing done, delete 30 days after that', () => {
    expect(scratchSweep([entry({ lastActive: 0 })], 29 * DAY)).toEqual([]);
    expect(scratchSweep([entry({ lastActive: 0 })], 31 * DAY)).toEqual([{ root: '/s/a', act: 'archive' }]);
    expect(scratchSweep([entry({ lastActive: 0, archivedAt: 31 * DAY })], 60 * DAY)).toEqual([]);
    expect(scratchSweep([entry({ lastActive: 0, archivedAt: 31 * DAY })], 62 * DAY)).toEqual([{ root: '/s/a', act: 'delete' }]);
  });

  it('never deletes one with a remote or unpushed work without asking', () => {
    expect(scratchSweep([entry({ archivedAt: 0, hasRemote: true })], 90 * DAY)).toMatchObject([{ root: '/s/a', act: 'ask' }]);
    expect(scratchSweep([entry({ archivedAt: 0, unpushed: true })], 90 * DAY)).toMatchObject([{ root: '/s/a', act: 'ask' }]);
  });
});

