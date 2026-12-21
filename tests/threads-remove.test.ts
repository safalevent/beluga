import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { batchCalls, threadFamily } from '../packages/mac/src/lib/thread-family.js';
import { threadFamilyView } from '../packages/mac/src/threads/threads-model.js';
import { projectThreads } from '../src/ui/thread-tree.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { rowHolders } from '../src/core/threads/holder.js';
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
  it('its threads go first, deepest first, and each link stays: on a quiet call too', async () => {
    for (const quiet of [false, true]) {
      const f = await family();
      const order: string[] = [];
      const real = manager.archive.bind(manager);
      const spy = vi.spyOn(manager, 'archive').mockImplementation((id, phase) => (order.push(id), real(id, phase)));
      expect(await ctl.archive(f.parent.id, false, { quiet })).toBe(true);
      spy.mockRestore();
      expect(order).toHaveLength(4);
      expect(order.indexOf(f.grand.id)).toBeLessThan(order.indexOf(f.child.id));
      expect(order.at(-1)).toBe(f.parent.id);
      for (const c of [f.child, f.other, f.grand]) {
        expect(now(c.id)).toMatchObject({ archived: true, archivedWith: f.parent.id });
        expect(now(c.id)!.thread!.parentGone).toBeUndefined();
      }
      if (!quiet) expect(toasts.at(-1)).toContain('3 threads');
    }
  });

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

  it('when the chat itself cannot go, the threads that went come back', async () => {
    const f = await family();
    const real = manager.archive.bind(manager);
    vi.spyOn(manager, 'archive').mockImplementation((id, phase) => (id === f.parent.id ? Promise.reject(new Error('locked')) : real(id, phase)));
    expect(await ctl.archive(f.parent.id)).toBe(false);
    for (const c of [f.child, f.other, f.grand]) {
      expect(now(c.id)!.archived).toBeFalsy();
      expect(now(c.id)!.archivedWith).toBeUndefined();
    }
  });

  it('by itself (`auto`), never while a thread works or needs you', async () => {
    const f = await family();
    store.dispatch({ type: 'question_add', question: { qid: 'q', channel: `ws:${f.grand.id}`, question: { kind: 'choice' } } as never });
    expect(await ctl.archive(f.parent.id, false, { quiet: true, auto: true })).toBe(false);
    expect(now(f.parent.id)!.archived).toBeFalsy();
    store.dispatch({ type: 'question_remove', qid: 'q' });
    expect(await ctl.archive(f.parent.id, false, { quiet: true, auto: true })).toBe(true);
    expect(now(f.grand.id)!.archived).toBe(true);
  });

  it('a thread’s worktree in another project keeps its uncommitted work and its branch', async () => {
    const parent = await ctl.newChat('chats', 'Plain', undefined, { quiet: true });
    const kid = (await ctl.newWorktree(projectId, 'fix', { quiet: true, thread: record(`ws:${parent!.id}`, 'Plain', `ws:${parent!.id}`, 1) }))!;
    writeFileSync(path.join(kid.path, 'new.txt'), 'mine\n');
    expect(await ctl.archive(parent!.id)).toBe(true);
    expect(existsSync(kid.path)).toBe(false);
    expect(now(kid.id)!.archived).toBe(true);
    await ctl.restore(parent!.id);
    expect(now(kid.id)!.archived).toBeFalsy();
    expect(readFileSync(path.join(kid.path, 'new.txt'), 'utf8')).toBe('mine\n');
    expect(now(kid.id)!.branch).toBe(kid.branch);
  });
});

describe('restoring a chat', () => {
  it('brings back the threads that went with it, not those archived before', async () => {
    const f = await family();
    await ctl.archive(f.other.id);
    await ctl.archive(f.parent.id);
    await ctl.restore(f.parent.id);
    for (const c of [f.parent, f.child, f.grand]) expect(now(c.id)!.archived).toBeFalsy();
    expect(now(f.other.id)!.archived).toBe(true);
    // Archived again, and the mark from the first time means nothing now.
    expect(now(f.child.id)!.archivedWith).toBeUndefined();
  });

  it('a thread brought back on its own brings the ones under it, and the chat brings the rest later', async () => {
    const f = await family();
    await ctl.archive(f.parent.id);
    await ctl.restore(f.child.id);
    expect(now(f.child.id)!.archived).toBeFalsy();
    expect(now(f.grand.id)!.archived).toBeFalsy();
    expect(now(f.other.id)!.archived).toBe(true);
    await ctl.restore(f.parent.id);
    expect(now(f.other.id)!.archived).toBeFalsy();
  });

  it('a thread kept beside an archived chat links to it again', async () => {
    const f = await family();
    manager.setThread(f.child.id, { ...now(f.child.id)!.thread!, parentGone: true });
    await ctl.archive(f.parent.id);
    await ctl.restore(f.parent.id);
    expect(now(f.child.id)!.thread!.parentGone).toBeUndefined();
  });
});

describe('deleting a chat', () => {
  it('the chat goes first, then its threads from the top, archived ones too', async () => {
    const f = await family();
    await ctl.archive(f.other.id);
    const order: string[] = [];
    const real = manager.remove.bind(manager);
    vi.spyOn(manager, 'remove').mockImplementation((id) => (order.push(id), real(id)));
    await ctl.remove(f.parent.id);
    expect(order).toHaveLength(4);
    expect(order.indexOf(f.child.id)).toBeLessThan(order.indexOf(f.grand.id));
    expect(order[0]).toBe(f.parent.id);
    for (const c of [f.parent, f.child, f.other, f.grand]) expect(now(c.id)).toBeUndefined();
    expect(toasts.at(-1)).toContain('3 threads');
  });

  it('when the chat itself cannot go, what is still here keeps its link', async () => {
    const f = await family();
    vi.spyOn(manager, 'remove').mockRejectedValue(new Error('locked'));
    await ctl.remove(f.parent.id);
    expect(now(f.parent.id)).toBeDefined();
    expect(now(f.child.id)!.thread!.parentGone).toBeUndefined();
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

  it('are archived with it, work and all, and come back linked; one archived before stays, and so does a task it started', async () => {
    const { top, first, second, task } = await works();
    await ctl.archive(second.id);
    expect(now(top.id)!.archived).toBeFalsy();
    expect(now(first.id)!.archived).toBeFalsy();
    writeFileSync(path.join(first.path, 'new.txt'), 'mine\n');
    expect(await ctl.archive(top.id)).toBe(true);
    expect(now(first.id)).toMatchObject({ archived: true, archivedWith: top.id });
    expect(existsSync(first.path)).toBe(false);
    expect(now(task.id)!.archived).toBeFalsy();
    await ctl.restore(top.id);
    expect(readFileSync(path.join(first.path, 'new.txt'), 'utf8')).toBe('mine\n');
    expect(manager.primaryOf(now(top.id)!)?.id).toBe(first.id);
    expect(now(second.id)!.archived).toBe(true);
  });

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
  const listed = (dir: string): Workspace | undefined => manager.list.flatMap((p) => p.workspaces).find((w) => w.path === dir && !w.archived);
  const branches = (): string => execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: repo, encoding: 'utf8' });

  beforeEach(async () => {
    plain = (await ctl.newChat('chats', 'Plain', undefined, { quiet: true }))!;
    repo = manager.list.find((p) => p.root)!.root;
  });

  it('belong to the chat; one elsewhere does not', async () => {
    const outside = path.join(path.dirname(repo), '..', 'elsewhere');
    sh(repo, 'worktree', 'add', '-b', 'elsewhere', outside);
    const dir = make('hand');
    await ctl.refresh();
    expect(listed(dir)).toMatchObject({ external: true, inChat: plain.id });
    expect(listed(realpathSync(outside))!.inChat).toBeUndefined();
    await ctl.archive(plain.id);
    expect(existsSync(outside)).toBe(true);
  });

  it('one its agent made anywhere else (a checker’s temporary worktree) is the chat’s too, threads off as well, and goes with it (BLG-1377)', async () => {
    store.dispatch({ type: 'prefs', prefs: { agentThreads: false } });
    const elsewhere = path.join(path.dirname(repo), '..', 'chk-whole');
    sh(repo, 'worktree', 'add', '--detach', elsewhere);
    await ctl.refresh();
    expect(listed(realpathSync(elsewhere))!.inChat).toBeUndefined();
    // What its Bash call ran, as the agent host sees it (relative to where it ran).
    ctl.noteMadeWorktrees(`ws:${plain.id}`, [path.join(repo, '..', '..', 'chk-whole')]);
    expect(listed(realpathSync(elsewhere))).toMatchObject({ external: true, inChat: plain.id });
    await ctl.refresh();
    expect(listed(realpathSync(elsewhere))!.inChat).toBe(plain.id);
    expect(await ctl.archive(plain.id, false, { quiet: true })).toBe(true);
    expect(existsSync(elsewhere)).toBe(false);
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

  it.skipIf(process.platform === 'win32')('one where a process works stays', async () => {
    const dir = make('served');
    await ctl.refresh();
    const proc = spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { cwd: dir });
    await new Promise((r) => proc.stdout.once('data', r));
    try {
      await ctl.archive(plain.id);
      expect(existsSync(dir)).toBe(true);
    } finally {
      const closed = new Promise((r) => proc.once('close', r));
      proc.kill('SIGKILL');
      await closed;
    }
  });

  it('a clean one that holds a worktree with changes stays too', async () => {
    writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'inner\n');
    const outer = make('outer');
    const inner = path.join(outer, 'inner');
    sh(repo, 'worktree', 'add', '-b', 'inner', inner);
    writeFileSync(path.join(inner, 'new.txt'), 'mine\n');
    await ctl.refresh();
    await ctl.archive(plain.id);
    expect(existsSync(path.join(inner, 'new.txt'))).toBe(true);
  });

  it('deleting the chat clears its folder around one with uncommitted changes, which is then on its own', async () => {
    const clean = make('clean');
    const dirty = make('dirty');
    writeFileSync(path.join(dirty, 'new.txt'), 'mine\n');
    writeFileSync(path.join(plain.path, 'note.txt'), 'x');
    await ctl.refresh();
    await ctl.remove(plain.id);
    expect(existsSync(clean)).toBe(false);
    expect(existsSync(path.join(plain.path, 'note.txt'))).toBe(false);
    expect(readFileSync(path.join(dirty, 'new.txt'), 'utf8')).toBe('mine\n');
    await ctl.refresh();
    expect(listed(dirty)!.inChat).toBeUndefined();
  });

  it('one with a conversation in Beluga is archived with the chat, work and all, and comes back with it', async () => {
    const dir = make('talked');
    await ctl.refresh();
    const id = listed(dir)!.id;
    manager.setModel(id, 'opus');
    await ctl.refresh();
    expect(listed(dir)).toMatchObject({ external: false, inChat: plain.id });
    writeFileSync(path.join(dir, 'new.txt'), 'mine\n');
    await ctl.archive(plain.id);
    expect(existsSync(dir)).toBe(false);
    await ctl.restore(plain.id);
    expect(readFileSync(path.join(dir, 'new.txt'), 'utf8')).toBe('mine\n');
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

  it('the threads its chats started elsewhere are archived with their chat, and come back with it once the project is added again', async () => {
    const app = root();
    const parent = await chat('Asks');
    const kid = await threadIn(other, parent, 'kid');
    const under = await threadIn(other, kid, 'under', 2);
    const bystander = (await ctl.newWorktree(other, 'bystander', { quiet: true }))!;
    expect(await ctl.removeProject(projectId)).toBe(true);
    for (const w of [kid, under]) {
      expect(now(w.id)!.archived).toBe(true);
      expect(existsSync(w.path)).toBe(false);
    }
    expect(now(bystander.id)!.archived).toBeFalsy();
    expect(execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: otherRoot, encoding: 'utf8' })).toContain(kid.branch);
    expect(toasts.at(-1)).toContain('2 threads in other projects');

    await ctl.addProject(app);
    await ctl.restore(parent.id);
    for (const [w, text] of [[kid, 'kid'], [under, 'under']] as const) {
      expect(now(w.id)!.archived).toBeFalsy();
      expect(readFileSync(path.join(w.path, 'new.txt'), 'utf8')).toBe(`${text}\n`);
    }
  });

  it('a worktree’s threads go the same way, and its own work is kept', async () => {
    const app = root();
    const parent = (await ctl.newWorktree(projectId, 'lead', { quiet: true }))!;
    writeFileSync(path.join(parent.path, 'mine.txt'), 'mine\n');
    const kid = await threadIn(other, parent, 'kid');
    expect(await ctl.removeProject(projectId)).toBe(true);
    expect(now(kid.id)).toMatchObject({ archived: true, archivedWith: parent.id });
    expect(toasts.at(-1)).toMatch(/1 worktree archived \(nothing lost\).*1 thread in another project/);
    await ctl.addProject(app);
    await ctl.restore(parent.id);
    expect(readFileSync(path.join(parent.path, 'mine.txt'), 'utf8')).toBe('mine\n');
    expect(now(kid.id)!.archived).toBeFalsy();
  });

  it('a thread here of a chat elsewhere is archived, its run ended; the chat stays and lists it no more', async () => {
    const parent = (await ctl.newChat(other, 'Elsewhere', undefined, { quiet: true }))!;
    const kid = await threadIn(projectId, parent, 'kid');
    const stays = await threadIn(other, parent, 'stays');
    manager.setThread(kid.id, { ...now(kid.id)!.thread!, owed: ['r'] });
    const app = root();
    const view = () => threadFamilyView(store.getState() as never, now(parent.id)!, []);
    expect(view()!.rows).toHaveLength(2);
    expect(await ctl.removeProject(projectId)).toBe(true);
    expect(now(parent.id)!.archived).toBeFalsy();
    expect(now(stays.id)!.archived).toBeFalsy();
    expect(view()!.rows.map((r) => r.id)).toEqual([stays.id]);
    await ctl.addProject(app);
    // Put away by a person: the chat is not told of it, and the work is here to restore.
    expect(now(kid.id)).toMatchObject({ archived: true, thread: { stopped: { by: 'person' } } });
    await ctl.restore(kid.id);
    expect(readFileSync(path.join(kid.path, 'new.txt'), 'utf8')).toBe('kid\n');
    expect(view()!.rows).toHaveLength(2);
  });

  it('when the project cannot go, the chats and the threads that went come back', async () => {
    const parent = await chat('Asks');
    const kid = await threadIn(other, parent, 'kid');
    vi.spyOn(manager, 'removeProject').mockRejectedValueOnce(new Error('locked'));
    expect(await ctl.removeProject(projectId)).toBe(false);
    expect(now(parent.id)!.archived).toBeFalsy();
    expect(now(kid.id)!.archived).toBeFalsy();
    expect(readFileSync(path.join(kid.path, 'new.txt'), 'utf8')).toBe('kid\n');
    expect(toasts.join(' ')).toContain('back in the sidebar');
  });

  it('when a chat cannot go, the project stays, with its other chats and their threads', async () => {
    const first = await chat('First');
    const kid = await threadIn(other, first, 'kid');
    const stuck = await chat('Stuck');
    await threadIn(other, stuck, 'kid-two');
    const real = manager.archive.bind(manager);
    vi.spyOn(manager, 'archive').mockImplementation((id, phase) => (id === stuck.id ? Promise.reject(new Error('locked')) : real(id, phase)));
    const remove = vi.spyOn(manager, 'removeProject');
    expect(await ctl.removeProject(projectId)).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    for (const w of manager.list.flatMap((p) => p.workspaces)) expect(w.archived, w.name).toBeFalsy();
    expect(now(kid.id)!.archivedWith).toBeUndefined();
    expect(store.getState().projects.some((p) => p.id === projectId)).toBe(true);
    expect(toasts.join(' ')).toContain('Couldn’t delete app');
  });

  it('a thread of the main folder, and one kept on its own, stay: each has its own row', async () => {
    const main = manager.list.find((p) => p.id === projectId)!.workspaces.find((w) => w.kind === 'main')!;
    const ofMain = await threadIn(other, main, 'of-main');
    const parent = await chat('Asks');
    const kept = await threadIn(other, parent, 'kept');
    manager.setThread(kept.id, { ...now(kept.id)!.thread!, parentGone: true });
    expect(await ctl.removeProject(projectId)).toBe(true);
    for (const w of [ofMain, kept]) {
      expect(now(w.id)!.archived).toBeFalsy();
      expect(existsSync(w.path)).toBe(true);
      expect(rowHolders(store.getState()).has(w.id)).toBe(false);
    }
  });

  it('a chat with no threads is not archived: it is back when the project is', async () => {
    const app = root();
    const plain = await chat('Plain');
    expect(await ctl.removeProject(projectId)).toBe(true);
    await ctl.addProject(app);
    expect(now(plain.id)!.archived).toBeFalsy();
  });

  it('a chat that works in a worktree of the same project is not archived either, only the worktree', async () => {
    const app = root();
    const plain = await chat('Plain');
    const { wt } = await manager.attachWorktree(plain.id, 'mine');
    expect(await ctl.removeProject(projectId)).toBe(true);
    await ctl.addProject(app);
    expect(now(plain.id)!.archived).toBeFalsy();
    expect(now(wt.id)!.archived).toBe(true);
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

  it('the dialog counts the threads elsewhere that go, and the threads here of chats elsewhere', async () => {
    const parent = await chat('Asks');
    const kid = await threadIn(other, parent, 'kid');
    await threadIn(projectId, parent, 'near');
    const away = (await ctl.newChat(other, 'Elsewhere', undefined, { quiet: true }))!;
    const guest = await threadIn(projectId, away, 'guest');
    const gone = await threadIn(other, parent, 'gone');
    await ctl.archive(gone.id);
    const st = (working: readonly string[] = []) => projectThreads({ ...store.getState(), selfId: 'me', log: working.map((id) => ({ type: 'agent', owner: 'me', status: 'started', channel: `ws:${id}` })) as never }, projectId);
    expect(st()).toEqual({ away: { count: 1, running: 0 }, guests: { count: 1, running: 0 } });
    expect(st([kid.id, guest.id, parent.id])).toEqual({ away: { count: 1, running: 1 }, guests: { count: 1, running: 1 } });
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

  it('a thread’s last turn never wakes a chat that goes; after a restore the chat hears what finished before, not that the archive stopped it', async () => {
    const wakes: string[] = [];
    const asks: Array<{ channel: string; id: string }> = [];
    const threads = service(wakes, asks, []);
    const parent = await chat('Parent');
    const start = async (title: string): Promise<string> => /thread "([^"]+)"/.exec(await threads.forRun(`ws:${parent.id}`)!.start({ task: 'work', title, where: 'read' }))![1]!;
    const works = await start('Works');
    const ended = await start('Ended');
    const real = manager.archive.bind(manager);
    vi.spyOn(manager, 'archive').mockImplementation(async (a, phase) => {
      // Their turns end while the family is going.
      if (a === works) finish(`ws:${works}`, asks[0]!.id, 'error', 'Stopped: its worktree was archived');
      return real(a, phase);
    });
    await ctl.archive(parent.id);
    expect(wakes).toEqual([]);
    expect(now(works)!.thread!.outcome).toMatchObject({ state: 'stopped', delivered: true });
    manager.setThread(ended, { ...now(ended)!.thread!, owed: [], outcome: { state: 'done', summary: 's', at: 1, delivered: false } });
    await ctl.restore(parent.id);
    expect(now(works)!.archived).toBeFalsy();
    threads.recover();
    await waitFor(() => wakes.length > 0);
    expect(wakes).toEqual([`ws:${parent.id}`]);
    threads.stop();
  });
});

describe('picked rows', () => {
  it('a row under another picked one gets no call of its own', async () => {
    const f = await family();
    const alone = await chat('Alone');
    const picked = (ids: readonly string[]) => batchCalls({ projects: manager.list }, ids);
    expect(picked([f.child.id, f.parent.id])).toEqual([f.parent.id]);
    expect(picked([f.parent.id, f.grand.id, alone.id])).toEqual([f.parent.id, alone.id]);
    expect(picked([f.child.id, f.grand.id, f.other.id])).toEqual([f.child.id, f.other.id]);
    await Promise.all(picked([f.grand.id, f.parent.id, alone.id]).map((id) => ctl.remove(id)));
    expect(toasts.filter((t) => /Couldn/.test(t))).toEqual([]);
    for (const c of [f.parent, f.child, f.other, f.grand, alone]) expect(now(c.id)).toBeUndefined();
  });
});

describe('what the dialog counts', () => {
  const ws = (id: string, thread?: ThreadRecord, archived?: boolean): Workspace => ({ id, projectRoot: '/r', name: id, path: `/r/${id}`, kind: 'chat', createdAt: 1, projectId: 'p', external: false, ...(thread ? { thread } : {}), ...(archived ? { archived: true } : {}) }) as Workspace;
  const state = (log: object[] = []) => ({
    selfId: 'me',
    log: log as never,
    projects: [{ id: 'p', name: 'p', root: '/r', workspaces: [ws('a'), ws('b', record('ws:a', 'a', 'ws:a', 1)), ws('c', record('ws:b', 'b', 'ws:a', 2)), ws('d', record('ws:a', 'a', 'ws:a', 1), true), ws('z')] }] as never,
  });

  it('the whole tree, with those working now; an archive leaves out the archived', () => {
    expect(threadFamily(state(), 'a', 'delete')).toMatchObject({ count: 3, running: 0 });
    expect(threadFamily(state(), 'a', 'archive')).toMatchObject({ count: 2, running: 0 });
    expect(threadFamily(state([{ type: 'agent', owner: 'me', status: 'started', channel: 'ws:c' }]), 'a', 'archive')).toMatchObject({ count: 2, running: 1 });
  });

  it('picked rows: every tree, each thread once, and a picked thread is not counted', () => {
    expect(threadFamily(state(), ['a', 'b'], 'delete')).toMatchObject({ count: 2, running: 0 });
    expect(threadFamily(state(), ['b', 'a', 'c', 'd'], 'delete')).toMatchObject({ count: 0, running: 0 });
    expect(threadFamily(state(), ['b', 'z'], 'archive')).toMatchObject({ count: 1, running: 0 });
  });
});
