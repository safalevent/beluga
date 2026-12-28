import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { ThreadService } from '../src/core/threads/service.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

const sh = (cwd: string, ...args: string[]): void => void execFileSync('git', args, { cwd, stdio: 'pipe' });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 80));

let store: Store;
let manager: WorkspaceManager;
let ctl: WorkspaceController;
let toasts: string[];
let projectId: string;

beforeEach(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-threads-remove-')));
  const repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@t');
  sh(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-m', 'init');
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

const record = (parent: string, parentTitle: string, root: string, depth: number): ThreadRecord => ({ parent, parentTitle, root, depth, task: 'work', startedAt: 1, owed: [] });

async function chat(title: string, thread?: ThreadRecord): Promise<Workspace> {
  const ws = await ctl.newChat(projectId, title, undefined, { quiet: true, ...(thread ? { thread } : {}) });
  return ws!;
}

/** A parent, its two threads, and a thread under the first. */
async function family() {
  const parent = await chat('Parent');
  const root = `ws:${parent.id}`;
  const child = await chat('Child', record(root, 'Parent', root, 1));
  const other = await chat('Other', record(root, 'Parent', root, 1));
  const grand = await chat('Grand', record(`ws:${child.id}`, 'Child', root, 2));
  return { parent, root, child, other, grand };
}

const now = (id: string): Workspace | undefined => manager.find(id);

describe('archiving a chat', () => {

  it('a thread that cannot go stays, on its own and with its last parent title, and the rest go on', async () => {
    const f = await family();
    const real = manager.archive.bind(manager);
    vi.spyOn(manager, 'archive').mockImplementation((id, phase) => (id === f.other.id ? Promise.reject(new Error('locked')) : real(id, phase)));
    expect(await ctl.archive(f.parent.id)).toBe(true);
    expect(now(f.child.id)!.archived).toBe(true);
    expect(now(f.other.id)!.archived).toBeFalsy();
    expect(now(f.other.id)!.thread).toMatchObject({ parentGone: true, parentTitle: 'Parent' });
  });

  it('a thread kept on its own before stays, with the threads under it', async () => {
    const f = await family();
    manager.setThread(f.child.id, { ...now(f.child.id)!.thread!, parentGone: true });
    expect(await ctl.archive(f.parent.id)).toBe(true);
    expect(now(f.child.id)!.archived).toBeFalsy();
    expect(now(f.grand.id)!.archived).toBeFalsy();
    expect(now(f.other.id)!.archived).toBe(true);
  });
});

describe('deleting a chat', () => {

  it('when the chat itself cannot go, what is still here keeps its link', async () => {
    const f = await family();
    vi.spyOn(manager, 'remove').mockRejectedValue(new Error('locked'));
    await ctl.remove(f.parent.id);
    expect(now(f.parent.id)).toBeDefined();
    expect(now(f.child.id)!.thread!.parentGone).toBeUndefined();
  });
});

describe('a chat from Slack whose summary goes out first', () => {
  it('leaves the sidebar at once, is still on disk until the post, and stays when that fails', async () => {
    let post: (ok: boolean) => void = () => undefined;
    const beforeLeaving = vi.fn(() => new Promise<boolean>((r) => (post = r)));
    ctl.setEndSummaries({ ask: () => undefined, waiting: () => true, beforeLeaving, left: () => undefined, notDone: () => undefined });
    const listed = (id: string): boolean => store.getState().projects.some((p) => p.workspaces.some((w) => w.id === id && !w.archived));
    const ws = await chat('From Slack');
    for (const end of ['archive', 'remove'] as const) {
      const calls = beforeLeaving.mock.calls.length;
      const go = async (ok: boolean): Promise<boolean> => {
        const before = beforeLeaving.mock.calls.length;
        const done = ctl[end](ws.id);
        await waitFor(() => beforeLeaving.mock.calls.length > before);
        expect(listed(ws.id)).toBe(false);
        expect(now(ws.id)).toBeDefined();
        expect(now(ws.id)!.archived).toBeFalsy();
        post(ok);
        return done;
      };
      expect(await go(false)).toBe(false);
      expect(listed(ws.id)).toBe(true);
      expect(await go(true)).toBe(true);
      expect(beforeLeaving.mock.calls.length).toBe(calls + 2);
      if (end === 'archive') {
        expect(now(ws.id)!.archived).toBe(true);
        await ctl.restore(ws.id);
      } else expect(now(ws.id)).toBeUndefined();
    }
  });
});

describe('the worktrees a chat works in', () => {
  const works = async () => {
    const top = await chat('Works');
    const first = (await manager.attachWorktree(top.id, 'first')).wt;
    const second = (await manager.attachWorktree(top.id, 'second')).wt;
    const task = (await ctl.newWorktree(projectId, 'task', { quiet: true }))!;
    manager.setStartedInChat(task.id, `ws:${top.id}`);
    return { top, first, second, task };
  };

  it('are deleted with it, but never with work that was not named', async () => {
    const { top, first, second, task } = await works();
    writeFileSync(path.join(first.path, 'new.txt'), 'mine\n');
    expect(await ctl.remove(top.id)).toBe(false);
    for (const w of [top, first, second]) expect(now(w.id)!.archived).toBeFalsy();
    expect(existsSync(path.join(first.path, 'new.txt'))).toBe(true);
    expect(await ctl.remove(top.id, { told: [first.id] })).toBe(true);
    for (const w of [top, first, second]) expect(now(w.id)).toBeUndefined();
    expect(existsSync(first.path)).toBe(false);
    expect(now(task.id)).toBeDefined();
  });
});

describe('worktrees made by hand in a chat’s folder', () => {
  let plain: Workspace;
  let repo: string;
  const make = (name: string): string => {
    const dir = path.join(plain.path, '.beluga', 'scratch', name);
    sh(repo, 'worktree', 'add', '-b', name, dir);
    return dir;
  };
  const branches = (): string => execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo, encoding: 'utf8' });

  beforeEach(async () => {
    plain = (await ctl.newChat('chats', 'Plain', undefined, { quiet: true }))!;
    repo = manager.list.find((p) => p.root)!.root;
  });

  it('go with it, branch kept; one with uncommitted changes stays, with a word about it', async () => {
    const clean = make('clean');
    const dirty = make('dirty');
    writeFileSync(path.join(dirty, 'new.txt'), 'mine\n');
    await ctl.refresh();
    expect(await ctl.archive(plain.id, false, { quiet: true })).toBe(true);
    expect(existsSync(clean)).toBe(false);
    expect(readFileSync(path.join(dirty, 'new.txt'), 'utf8')).toBe('mine\n');
    expect(branches()).toContain('clean');
    expect(toasts.join(' ')).toContain('dirty');
  });
});

describe('deleting a project', () => {
  let other: string;
  let otherRoot: string;
  const root = (): string => manager.list.find((p) => p.id === projectId)!.root;
  const threadIn = async (project: string, parent: Workspace, name: string, depth = 1): Promise<Workspace> => {
    const ws = (await ctl.newWorktree(project, name, { quiet: true, thread: record(`ws:${parent.id}`, parent.name, `ws:${parent.id}`, depth) }))!;
    writeFileSync(path.join(ws.path, 'new.txt'), `${name}\n`);
    return ws;
  };

  beforeEach(async () => {
    otherRoot = path.join(path.dirname(root()), 'other');
    execFileSync('git', ['clone', '-q', root(), otherRoot], { stdio: 'pipe' });
    sh(otherRoot, 'remote', 'remove', 'origin');
    await ctl.addProject(otherRoot);
    other = manager.list.find((p) => p.root === otherRoot)!.id;
  });

  it('added back while its threads still go: the delete cannot take it out again', async () => {
    const app = root();
    const parent = await chat('Asks');
    await threadIn(other, parent, 'kid');
    const removing = ctl.removeProject(projectId);
    const adding = ctl.addProject(app);
    expect(await removing).toBe(true);
    expect(await adding).toMatchObject({ project: { id: projectId } });
    await ctl.refresh();
    expect(manager.list.some((p) => p.id === projectId)).toBe(true);
  });
});

describe('a kept thread, on the real records', () => {
  function service(wakes: string[], asks: Array<{ channel: string; id: string }>, stops: string[]): ThreadService {
    return new ThreadService({
      store,
      selfId: () => 'me',
      projects: () => manager.list,
      find: (id) => manager.find(id),
      setThread: (id, thread) => manager.setThread(id, thread),
      newWorktree: async () => undefined,
      newChat: (p, title, o) => ctl.newChat(p, title, undefined, { quiet: true, ...o }),
      setAgent: () => undefined,
      followPick: () => undefined,
      setEffort: () => undefined,
      ask: (_prompt, channel, id) => void asks.push({ channel, id }),
      stopRun: (channel) => void stops.push(channel),
      runsAgent: () => true,
      canSteer: () => true,
      wake: (channel) => void wakes.push(channel),
      wakeMs: 5,
      hasMacChat: () => true,
      leaving: (id) => ctl.isLeaving(id),
      terminalDriving: () => false,
    });
  }
  const finish = (channel: string, requestId: string, event: 'done' | 'error' = 'done', text = 'Done.') => store.dispatch({ type: 'agent_event', owner: 'me', requestId, requester: 'me', event, text, ts: Date.now(), channel });

  it('still runs, keeps its result, can start a thread and can be stopped; nothing wakes the gone parent', async () => {
    const wakes: string[] = [];
    const asks: Array<{ channel: string; id: string }> = [];
    const stops: string[] = [];
    const threads = service(wakes, asks, stops);
    const parent = await chat('Parent');
    const started = await threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title: 'Kept', where: 'read' });
    const kept = /thread "([^"]+)"/.exec(started)![1]!;
    manager.setThread(kept, { ...now(kept)!.thread!, parentGone: true });
    await ctl.remove(parent.id);
    expect(now(kept)).toBeDefined();

    finish(`ws:${kept}`, asks[0]!.id);
    await settle();
    expect(wakes).toEqual([]);
    expect(now(kept)!.thread!.outcome).toMatchObject({ state: 'done', delivered: false });

    const under = await threads.forRun(`ws:${kept}`)!.start({ task: 'more', title: 'Under', where: 'read' });
    const grand = /thread "([^"]+)"/.exec(under)![1]!;
    expect(now(grand)!.thread).toMatchObject({ parent: `ws:${kept}` });
    expect(threads.stopTree(`ws:${kept}`)).toBe(1);
    expect(stops).toEqual([`ws:${grand}`]);
    threads.stop();
  });
});
