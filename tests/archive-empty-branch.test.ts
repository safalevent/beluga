import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCm, verb } from './fake-cm.js';

/**
 * B2-58: archiving a worktree that did nothing removes its branch, and Restore makes it again where
 * it started. One with any work keeps its branch. The same rule for git and for a Plastic task.
 */

// Archiving scans the computer's processes for the folder's leftovers (over a second on Windows); nothing runs here.
vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0 }) }));

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');
const { Board } = await import('../src/core/board/board.js');
const { BoardWork } = await import('../src/core/board/work.js');
const { Store, initialState } = await import('../src/core/store.js');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (name: string): string => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), name)));
  dirs.push(dir);
  return dir;
};

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

describe('a git worktree', () => {
  async function project() {
    const base = temp('beluga-empty-git-');
    const origin = path.join(base, 'app.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
    const repo = path.join(base, 'code', 'app');
    mkdirSync(repo, { recursive: true });
    sh(repo, 'init', '-b', 'main');
    sh(repo, 'config', 'user.email', 't@example.com');
    sh(repo, 'config', 'user.name', 'T');
    writeFileSync(path.join(repo, 'README.md'), '# hi\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', origin);
    sh(repo, 'push', '-u', 'origin', 'main');
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [repo], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const id = mgr.list.find((p) => p.root)!.id;
    const has = (branch: string): boolean => sh(repo, 'branch', '--list', branch) !== '';
    return { repo, origin, mgr, id, has };
  }

  it('with a commit or an uncommitted file keeps its branch', async () => {
    const { mgr, id, has } = await project();
    const committed = await mgr.createWorktree(id, 'committed');
    writeFileSync(path.join(committed.path, 'a.txt'), 'a');
    sh(committed.path, 'add', '.');
    sh(committed.path, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-m', 'work');
    const dirty = await mgr.createWorktree(id, 'dirty');
    writeFileSync(path.join(dirty.path, 'new.txt'), 'mine');
    for (const ws of [committed, dirty]) {
      await mgr.archive(ws.id);
      expect(has(ws.branch!)).toBe(true);
      expect(mgr.find(ws.id)?.branchRemoved).toBeUndefined();
    }
    await mgr.restore(dirty.id);
    expect(existsSync(path.join(dirty.path, 'new.txt'))).toBe(true);
  });
});

describe('a Plastic task', () => {
  const REP = 'Cloud Repositories/game@team@example.com';

  /** A fake server: its branches, their changesets and reviews, and whether it answers. */
  async function project() {
    const base = temp('beluga-empty-plastic-');
    const root = path.join(base, 'code', 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
    const server = { branches: new Set<string>(), changesets: new Map<string, number[]>(), reviews: new Set<string>(), down: false, lost: new Set<number>(), head: 7 };
    const on = new Map<string, string>();
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'status' && args[1] === '--header') return `${cwd === root ? '/main' : on.get(cwd)}@${REP} (cs:${server.head} - head)\n`;
      if (args[0] === 'status') return `STATUS ${server.head} game\n`;
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      if (args[0] === 'switch') on.set(cwd, args[1]!.replace(/^br:/, ''));
      if (args[0] !== 'find' && args[0] !== 'branch') return '';
      if (server.down) throw new Error('The server could not be reached');
      const q = args[2] ?? '';
      if (args[0] === 'find' && args[1] === 'changeset') {
        const id = /changesetid=(\d+)/.exec(q)?.[1];
        if (id) return server.lost.has(Number(id)) ? '' : `${id}\n`;
        return (server.changesets.get(/branch='([^']+)'/.exec(q)?.[1] ?? '') ?? []).join('\n');
      }
      if (args[0] === 'find' && args[1] === 'review') return server.reviews.has(/br:([^']+)/.exec(q)?.[1] ?? '') ? '12\n' : '';
      if (args[0] === 'find' && args[1] === 'branch') {
        const parent = /br:([^']+)/.exec(q)?.[1] ?? '';
        return [...server.branches].filter((b) => b.startsWith(`${parent}/`) && !b.slice(parent.length + 1).includes('/')).join('\n');
      }
      const name = args[2]!.replace(/^br:/, '');
      if (args[1] === 'create') {
        if (server.branches.has(name)) throw new Error(`The branch ${name} already exists.`);
        const cs = /cs:(\d+)/.exec(args.find((a) => a.startsWith('--changeset=')) ?? '')?.[1];
        if (cs && server.lost.has(Number(cs))) throw new Error(`The changeset ${cs} does not exist.`);
        server.branches.add(name);
      }
      if (args[1] === 'delete') server.branches.delete(name);
      return '';
    });
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    mgr.cm = cm;
    mgr.plasticIgnore = path.join(base, 'ignore.conf');
    mgr.addProject(root);
    await mgr.refresh();
    const id = mgr.list.find((p) => p.root === root)!.id;
    const did = (what: string): string[][] => calls.filter((c) => verb(c) === what).map((c) => [...c.args]);
    return { mgr, id, server, calls, did };
  }

  it('that did nothing loses its branch on the server on archive, and Restore makes it again at the changeset it started from', async () => {
    const { mgr, id, server, did } = await project();
    const task = await mgr.createWorktree(id, 'idle');
    expect(server.branches.has(task.branch!)).toBe(true);
    const said: string[] = [];
    await mgr.archive(task.id, undefined, { say: (l) => said.push(l) });
    expect(server.branches.has(task.branch!)).toBe(false);
    expect(mgr.find(task.id)).toMatchObject({ archived: true, branch: task.branch, branchRemoved: { at: '7' } });
    expect(said).toHaveLength(1);

    // /main moved on meanwhile: it starts again at 7.
    server.head = 9;
    await mgr.restore(task.id);
    expect(did('branch create').at(-1)).toEqual(expect.arrayContaining([`br:${task.branch}`, '--changeset=cs:7']));
    const back = mgr.find(task.id)!;
    expect(back).toMatchObject({ archived: false, branch: task.branch, plasticTask: { baseCs: 7 } });
    expect(back.branchRemoved).toBeUndefined();
    expect(existsSync(path.join(task.path, '.plastic'))).toBe(true);
  });

  it('with a changeset, a review or a branch under it keeps its branch', async () => {
    const { mgr, id, server, did } = await project();
    const worked = await mgr.createWorktree(id, 'worked');
    server.changesets.set(worked.branch!, [8]);
    const reviewed = await mgr.createWorktree(id, 'reviewed');
    server.reviews.add(reviewed.branch!);
    const parent = await mgr.createWorktree(id, 'parent');
    server.branches.add(`${parent.branch}/someone-elses`);
    for (const ws of [worked, reviewed, parent]) {
      await mgr.archive(ws.id);
      expect(mgr.find(ws.id)).toMatchObject({ archived: true });
      expect(mgr.find(ws.id)?.branchRemoved).toBeUndefined();
    }
    expect(did('branch delete')).toEqual([]);
    await mgr.restore(worked.id);
    expect(mgr.find(worked.id)).toMatchObject({ archived: false, branch: worked.branch });
  });

  it('archives all the same when the server can’t be reached: the branch stays, and one line says so', async () => {
    const { mgr, id, server } = await project();
    const task = await mgr.createWorktree(id, 'idle');
    server.down = true;
    const said: string[] = [];
    await mgr.archive(task.id, undefined, { say: (l) => said.push(l) });
    expect(mgr.find(task.id)).toMatchObject({ archived: true });
    expect(mgr.find(task.id)?.branchRemoved).toBeUndefined();
    expect(server.branches.has(task.branch!)).toBe(true);
    expect(said).toHaveLength(1);
  });

  it('whose starting changeset is gone: Restore says so and makes nothing, and the next Restore starts it from the newest', async () => {
    const { mgr, id, server } = await project();
    const task = await mgr.createWorktree(id, 'idle');
    await mgr.archive(task.id);
    server.lost.add(7);
    server.head = 9;
    await expect(mgr.restore(task.id)).rejects.toThrow(/7/);
    expect(mgr.find(task.id)).toMatchObject({ archived: true, branchRemoved: { at: '7', newest: true } });
    expect(server.branches.has(task.branch!)).toBe(false);
    expect(existsSync(task.path)).toBe(false);

    await mgr.restore(task.id);
    expect(server.branches.has(task.branch!)).toBe(true);
    expect(mgr.find(task.id)).toMatchObject({ archived: false, branch: task.branch, plasticTask: { baseCs: 9 } });
  });

  it('comes back as -2 when its branch name was taken meanwhile, and nothing is left when its folder can’t be made', async () => {
    const { mgr, id, server } = await project();
    const task = await mgr.createWorktree(id, 'idle');
    await mgr.archive(task.id);
    server.branches.add(task.branch!);
    await mgr.restore(task.id);
    expect(mgr.find(task.id)?.branch).toBe(`${task.branch}-2`);

    const other = await mgr.createWorktree(id, 'other');
    await mgr.archive(other.id);
    const real = mgr.cm;
    mgr.cm = async (cwd, args, input) => {
      if (args[0] === 'switch') throw new Error('The disk is full');
      return real(cwd, args, input);
    };
    await expect(mgr.restore(other.id)).rejects.toThrow();
    expect(server.branches.has(other.branch!)).toBe(false);
    expect(existsSync(other.path)).toBe(false);
    expect(mgr.find(other.id)).toMatchObject({ archived: true, branchRemoved: { at: '7' } });
  });
});
