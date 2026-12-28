import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Its functions can be replaced one at a time (an ES module's own cannot).
vi.mock('../src/workspaces/git.js', async (load) => ({ ...(await load<object>()) }));
import { removeChatWorktrees } from '../src/core/chat-worktree-cleanup.js';
import type { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { ThreadService } from '../src/core/threads/service.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import * as gitLib from '../src/workspaces/git.js';
import { inUse } from '../src/workspaces/leftovers.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';

/**
 * What an archive or a delete of a chat must never lose or leave behind, on real repositories: work
 * nobody was told of, ignored files, commits with no branch, a thread still being made.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

let base: string;
let repo: string;
let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let toasts: string[];
let projectId: string;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-threads-safety-')));
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(path.join(repo, 'package.json'), '{}\n');
  writeFileSync(path.join(repo, '.gitignore'), '.env\nresults/\nnode_modules/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  store.dispatch({ type: 'prefs', prefs: { agentThreads: true } });
  toasts = [];
  manager = new WorkspaceManager(wsStore);
  ctl = new WorkspaceController({ manager, store, shares: new ShareService([]), selfId: () => 'me', toast: (t) => void toasts.push(t), intend: () => undefined, askClaude: () => undefined, claudeHome: path.join(base, 'claude'), moveToTrash: async () => undefined });
  await ctl.refresh();
  projectId = manager.list.find((p) => p.root)!.id;
});

afterEach(() => void vi.restoreAllMocks());

const record = (parent: string, depth = 1, root = parent): ThreadRecord => ({ parent, parentTitle: 'Parent', root, depth, task: 'work', startedAt: 1, owed: [] });
const now = (id: string): Workspace | undefined => manager.find(id);
const chat = async (title = 'Parent'): Promise<Workspace> => (await ctl.newChat(projectId, title, undefined, { quiet: true }))!;
const plainChat = async (): Promise<Workspace> => (await ctl.newChat('chats', 'Plain', undefined, { quiet: true }))!;
const thread = async (parent: Workspace, name: string, depth = 1): Promise<Workspace> => (await ctl.newWorktree(projectId, name, { quiet: true, thread: record(`ws:${parent.id}`, depth) }))!;
const hand = (parent: Workspace, name: string): string => {
  const dir = path.join(parent.path, '.beluga', 'scratch', name);
  git(repo, 'worktree', 'add', '-b', name, dir);
  return dir;
};
const commitIn = (dir: string, file: string): string => {
  writeFileSync(path.join(dir, file), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', `only here: ${file}`);
  return git(dir, 'rev-parse', 'HEAD').trim();
};

describe('worktrees made by hand in a chat’s folder', () => {

  it('the cleanup itself keeps one with no branch and one an agent works in', async () => {
    const c = await plainChat();
    const detached = hand(c, 'loose');
    const busy = hand(c, 'busy');
    git(detached, 'checkout', '-q', '--detach');
    commitIn(detached, 'only.txt');
    // The list still says it is on its branch: the folder is what counts.
    const list = [detached, busy].map((dir) => ({ id: dir, name: path.basename(dir), path: dir, projectRoot: repo, branch: path.basename(dir) }) as Workspace);
    const res = await removeChatWorktrees(list, (w) => w.name === 'busy', (_repo, job) => job());
    expect(res).toEqual({ removed: 0, kept: expect.arrayContaining(['loose', 'busy']) });
    expect([existsSync(detached), existsSync(busy)]).toEqual([true, true]);
  });

  it('one with no branch whose only own commit merges branches goes: a check’s combined worktree (BLG-1377)', async () => {
    const c = await plainChat();
    const task = hand(c, 'task');
    commitIn(task, 'task.txt');
    const combined = hand(c, 'combined');
    git(combined, 'checkout', '-q', '--detach');
    git(combined, '-c', 'user.email=t@t', '-c', 'user.name=T', 'merge', '-q', '--no-ff', '--no-edit', 'task');
    const list = [combined].map((dir) => ({ id: dir, name: path.basename(dir), path: dir, projectRoot: repo }) as Workspace);
    expect(await removeChatWorktrees(list, () => false, (_repo, job) => job())).toEqual({ removed: 1, kept: [] });
    expect(existsSync(combined)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('no answer about who works in a folder reads as “somebody does”', async () => {
    const dir = path.join(base, 'used');
    mkdirSync(dir);
    const bin = path.join(base, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const was = process.env.PATH;
    expect(await inUse(dir)).toBe(false);
    const proc = spawn('/bin/sleep', ['60'], { cwd: dir });
    try {
      process.env.PATH = `${bin}:${was}`;
      expect(await inUse(dir)).toBe(true);
    } finally {
      process.env.PATH = was;
      proc.kill();
    }
  });
});

describe('deleting a chat with threads', () => {

  it('an archived thread’s uncommitted work counts', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    writeFileSync(path.join(kid.path, 'new.txt'), 'mine\n');
    await ctl.archive(parent.id);
    expect(await ctl.deleteLoss(kid.id)).toEqual({ files: 1, unpushed: 0 });
    expect(await ctl.remove(parent.id)).toBe(false);
    expect(await ctl.remove(parent.id, { told: [kid.id] })).toBe(true);
  });

  it('a check that fails or never answers is no “nothing to lose”', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    vi.spyOn(manager, 'deleteLoss').mockRejectedValueOnce(new Error('git is stuck'));
    expect(await ctl.remove(parent.id)).toBe(false);
    expect(toasts.at(-1)).toMatch(/kid \(Beluga could not check it\)/);
    expect(now(kid.id)).toBeDefined();
    vi.spyOn(manager, 'deletePlan').mockRejectedValueOnce(new Error('git is stuck'));
    await expect(ctl.deletePlan(kid.id)).rejects.toThrow('git is stuck');
  });

  it('judges each thread again as it goes: work it got meanwhile keeps it, on its own', async () => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    const real = manager.remove.bind(manager);
    vi.spyOn(manager, 'remove').mockImplementation(async (id) => {
      await real(id);
      if (id === parent.id) writeFileSync(path.join(kid.path, 'last-words.txt'), 'x');
    });
    expect(await ctl.remove(parent.id)).toBe(true);
    expect(now(kid.id)!.thread).toMatchObject({ parentGone: true });
    expect(existsSync(path.join(kid.path, 'last-words.txt'))).toBe(true);
    expect(toasts.at(-1)).toContain('kid');
  });

  it('when git cannot list the worktrees, a chat with one in its folder stays, and Beluga says so', async () => {
    for (const on of [true, false]) {
      store.dispatch({ type: 'prefs', prefs: { agentThreads: on } });
      const c = await plainChat();
      const dir = hand(c, `unlisted-${on}`);
      writeFileSync(path.join(dir, 'mine.txt'), 'mine\n');
      const other = await plainChat();
      const list = vi.spyOn(gitLib, 'listWorktrees').mockRejectedValue(new Error('git is stuck'));
      expect(await ctl.remove(c.id)).toBe(false);
      expect(now(c.id)).toBeDefined();
      expect(readFileSync(path.join(dir, 'mine.txt'), 'utf8')).toBe('mine\n');
      expect(toasts.at(-1)).toMatch(/could not list the worktrees of “app”.*deleted nothing/);
      // A chat with no worktree in its folder has nothing that is unknown.
      expect(await ctl.remove(other.id)).toBe(true);
      list.mockRestore();
      await ctl.refresh();
    }
  });

  it.each(['archive', 'remove'] as const)('a %s that breaks off brings the chat and its threads back into view', async (how) => {
    const parent = await chat();
    const kid = await thread(parent, 'kid');
    const shown = (): string[] => store.getState().projects.flatMap((p) => p.workspaces).filter((w) => !w.archived && [parent.id, kid.id].includes(w.id)).map((w) => w.id);
    vi.spyOn(ctl, how === 'remove' ? 'refresh' : ('takeFamily' as never)).mockRejectedValueOnce(new Error('EMFILE: too many open files') as never);
    expect(await ctl[how](parent.id).catch(() => false)).toBe(false);
    expect(shown().sort()).toEqual([parent.id, kid.id].sort());
    if (how === 'remove') expect(toasts.at(-1)).toMatch(/Couldn’t delete Parent: EMFILE/);
  });

  it('a typed or old call with “keep” is refused for an archive and for a delete', async () => {
    const archive = vi.fn();
    const remove = vi.fn();
    const session = { workspaces: { archive, remove } } as unknown as Session;
    expect(() => HANDLERS['workspaces.archive'](session, 'x', false, { children: 'keep' })).toThrow(/did nothing/);
    expect(() => HANDLERS['workspaces.remove'](session, 'x', { children: 'keep' })).toThrow(/did nothing/);
    expect([archive.mock.calls, remove.mock.calls]).toEqual([[], []]);
  });
});

describe('a thread still being made while its chat goes', () => {
  const service = (gate: Promise<void>, asks: string[]): ThreadService =>
    new ThreadService({
      store,
      selfId: () => 'me',
      projects: () => manager.list,
      find: (id) => manager.find(id),
      setThread: (id, t) => ctl.setThread(id, t),
      newWorktree: async (p, n, o) => {
        await gate;
        return ctl.newWorktree(p, n, { quiet: true, ...o });
      },
      newChat: (p, t, o) => ctl.newChat(p, t, undefined, { quiet: true, ...o }),
      setAgent: () => undefined,
      setEffort: () => undefined,
      ask: (_prompt, channel) => void asks.push(channel),
      stopRun: () => undefined,
      runsAgent: () => true,
      canSteer: () => true,
      wake: () => undefined,
      hasMacChat: () => true,
      leaving: (id) => ctl.isLeaving(id),
      goWith: (child, parent) => ctl.goWith(child, parent),
      terminalDriving: () => false,
      followPick: () => undefined,
    });

  it('when the archive fails, the thread starts as asked', async () => {
    const parent = await chat();
    let open!: () => void;
    const asks: string[] = [];
    const threads = service(new Promise<void>((r) => (open = r)), asks);
    vi.spyOn(manager, 'archive').mockRejectedValueOnce(new Error('locked'));
    const started = threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title: 'Late' });
    const archived = ctl.archive(parent.id);
    open();
    expect(await archived).toBe(false);
    expect(await started).toContain('Started thread');
    expect(asks).toHaveLength(1);
    threads.stop();
  });
});
