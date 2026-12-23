import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { sweepResidue } from '../src/factory/residue-run.js';
import { cleanWorktrees } from '../src/factory/upkeep-run.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { deletesSettled } from '../src/workspaces/others.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/** A factory's daily cleanup on real worktrees (BLG-1708): what it archives, and what it never takes. */

const DAY = 86_400_000;
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });

let base: string;
let repo: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let running: string[];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-cleanup-')));
  repo = path.join(base, 'app');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [], projects: [repo], hidden: [] });
  store = new Store(initialState('room'));
  manager = new WorkspaceManager(wsStore);
  manager.mergedPrAtHead = async () => false;
  ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude') });
  running = [];
  await ctl.refresh();
});
afterEach(async () => {
  await deletesSettled();
  rmSync(base, { recursive: true, force: true });
});

const projectId = (): string => store.getState().projects.find((p) => p.root)!.id;
const make = async (name: string): Promise<Workspace> => (await ctl.newWorktree(projectId(), name, { quiet: true }))!;
const commit = (w: Workspace, file: string): void => {
  writeFileSync(path.join(w.path, file), file);
  git(w.path, 'add', '-A');
  git(w.path, 'commit', '-q', '-m', file);
};
const clean = async (days: number) => {
  const runs = { ownerOf: () => 'mia', queue: { runs: () => ({ running: running.map((key) => ({ key })) }), line: () => [] } } as unknown as Parameters<typeof cleanWorktrees>[0];
  return (await cleanWorktrees(runs, { store, workspaces: ctl }, 14, Date.now() + days * DAY))!;
};

describe('the daily cleanup', () => {
  it('archives what loses nothing (squash-merged too), keeps the rest with why, and the sweep leaves the archive alone', async () => {
    const [empty, dirty, ahead, squashed] = [await make('empty'), await make('dirty'), await make('ahead'), await make('squashed')];
    writeFileSync(path.join(dirty.path, 'new.txt'), 'x');
    commit(ahead, 'a.txt');
    commit(squashed, 'one.txt');
    commit(squashed, 'two.txt');
    git(repo, 'merge', '-q', '--squash', squashed.branch!);
    git(repo, 'commit', '-q', '-m', 'squashed (#1)');
    expect((await clean(13)).archived).toEqual([]);
    const out = await clean(15);
    expect([...out.archived].sort()).toEqual([empty.id, squashed.id].sort());
    expect(Object.fromEntries(out.kept.map((k) => [k.name, k.why]))).toEqual({ dirty: 'it has changes not committed', ahead: 'it has commits not pushed' });
    // Said in the worktree's own conversation, never in the room.
    expect(store.getState().log.filter((l) => l.type === 'system' && l.text.includes('cleanup kept')).map((l) => l.channel).sort()).toEqual([`ws:${dirty.id}`, `ws:${ahead.id}`].sort());
    expect((await sweepResidue({ session: { store, workspaces: ctl }, dir: base })).removed).toEqual([]);
    expect(manager.find(empty.id)).toMatchObject({ archived: true });
    expect(manager.find(empty.id)?.kept).toBeUndefined();
    // It says why it went, until it's restored.
    expect(manager.find(empty.id)?.putAway?.why).toBe('nothing new on its branch, quiet for 15 days');
    await ctl.restore(empty.id);
    expect(manager.find(empty.id)?.putAway).toBeUndefined();
  }, 60_000);

  it('never takes one whose chat is at work or was used lately, one with an open pull request, one kept, or another tool’s', async () => {
    const pr = await make('has-pr');
    store.dispatch({ type: 'pr', id: pr.id, pr: { number: 1, state: 'OPEN', title: 't', url: 'https://x' } } as never);
    manager.markKept((await make('kept')).id, 'you kept it');
    await ctl.setStay((await make('stays')).id, true);
    git(repo, 'worktree', 'add', '-q', '-b', 'by-hand', path.join(base, 'by-hand'));
    const chat = (await ctl.newChat('chats', 'job'))!;
    const { wt } = await manager.attachWorktree(chat.id, 'its-work', { project: projectId() });
    await ctl.refresh();
    // The run is the chat's: nothing runs under the worktree's own name.
    running = [`ws:${chat.id}`];
    expect(await clean(15)).toMatchObject({ archived: [], kept: [] });
    running = [];
    manager.addUsage(chat.id, { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, Date.now() + 10 * DAY);
    await ctl.refresh();
    expect((await clean(15)).archived).toEqual([]);
    // Keep on the chat keeps the worktree it works in.
    await ctl.setStay(chat.id, true);
    expect((await clean(25)).archived).toEqual([]);
    await ctl.setStay(chat.id, false);
    expect((await clean(25)).archived).toEqual([wt.id]);
  }, 60_000);
});
