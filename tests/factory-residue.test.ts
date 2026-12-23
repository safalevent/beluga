import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { planResidue } from '../src/factory/residue.js';
import { sweepResidue } from '../src/factory/residue-run.js';
import { ShortLived, runThere, sweepShortLived } from '../src/factory/run-there.js';
import type { Workspace } from '../src/workspaces/types.js';

/** Nothing left on a factory unless you keep it (BLG-1669): every path that runs work there, then what's left. */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

/** The factory: its worktrees folder, its factory folder, and a pushed-to origin. */
function factory() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'residue-'));
  const trees = path.join(root, 'worktrees');
  const dir = path.join(root, 'factory');
  const origin = path.join(root, 'origin.git');
  mkdirSync(trees, { recursive: true });
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', origin]);
  /** A worktree there, as a git repo with a scratch folder; pushed: its commit is on origin. */
  const tree = (id: string, o: { pushed?: boolean; dirty?: boolean } = {}): string => {
    const at = path.join(trees, id);
    mkdirSync(path.join(at, '.beluga', 'scratch'), { recursive: true });
    writeFileSync(path.join(at, '.beluga', 'scratch', 'log.txt'), 'ran');
    git(at, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(at, 'a.txt'), id);
    git(at, 'add', 'a.txt');
    git(at, 'commit', '-q', '-m', id);
    git(at, 'remote', 'add', 'origin', origin);
    if (o.pushed) git(at, 'push', '-q', 'origin', `main:${id}`);
    if (o.dirty) writeFileSync(path.join(at, 'b.txt'), 'not committed');
    return at;
  };
  const left = (): string[] => readdirSync(trees);
  return { root, trees, dir, tree, left };
}

const ws = (id: string, at: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, path: at, kind: 'worktree', projectId: 'p', projectRoot: '/p', createdAt: 0, external: false, ...extra }) as Workspace;

function daemon(list: Workspace[]) {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'app', root: '/p', base: 'main', workspaces: list }] });
  const kept = new Map<string, string | undefined>();
  const workspaces = {
    remove: async (id: string) => {
      const w = store.getState().projects[0]!.workspaces.find((x) => x.id === id)!;
      rmSync(w.path, { recursive: true, force: true });
      store.dispatch({ type: 'projects', projects: [{ ...store.getState().projects[0]!, workspaces: store.getState().projects[0]!.workspaces.filter((x) => x.id !== id) }] });
      return true;
    },
    manager: { markKept: (id: string, why: string | undefined) => void kept.set(id, why) },
  } as unknown as WorkspaceController;
  return { session: { store, workspaces }, kept };
}

const hold = () => ({ token: '', chunks: 0 });

describe('nothing left on the factory', () => {
  it('after each path: run_on_place (done, timed out, crashed), a task and a thread moved back', async () => {
    const f = factory();
    // run_on_place: a short-lived worktree, removed when its command ends, also on a timeout.
    const list = new ShortLived(path.join(f.dir, 'run-there.json'));
    const removeDir = async (id: string): Promise<void> => rmSync(path.join(f.trees, id), { recursive: true, force: true });
    for (const [id, exec] of [['run-ok', async () => ({ ok: true, exitCode: 0 })], ['run-timeout', async () => ({ ok: true, timedOut: true })]] as const) {
      f.tree(id);
      await runThere({ ready: async () => 'p', land: async () => id, pathOf: () => path.join(f.trees, id), exec, remove: removeDir, shortLived: list, hold }, { token: 't', project: { name: 'app' }, from: 'Kay’s Mac', command: 'npm test' });
    }
    // One at work is left alone; after a crash (the list read again at start) it is swept.
    f.tree('run-crashed');
    list.add('run-crashed');
    expect(await sweepShortLived({ remove: removeDir, shortLived: list })).toBe(0);
    const again = new ShortLived(path.join(f.dir, 'run-there.json'));
    expect(await sweepShortLived({ remove: removeDir, shortLived: again })).toBe(1);
    // A task and a thread moved back here (Move To ▸ This Mac): archived there, with where they went.
    const task = ws('task-moved', f.tree('task-moved'), { archived: true, continuedOn: 'Kay’s Mac' } as Partial<Workspace>);
    const thread = ws('thread-moved', f.tree('thread-moved', { dirty: true }), { archived: true, continuedOn: 'Kay’s Mac' } as Partial<Workspace>);
    const d = daemon([task, thread]);
    const out = await sweepResidue({ session: d.session, dir: f.dir });
    expect([...out.removed].sort()).toEqual(['task-moved', 'thread-moved']);
    expect(f.left()).toEqual([]);
    expect(again.list()).toEqual([]);
  });

  it('an archived worktree stays in the archive, and a Kept mark from when its git could not be read goes', async () => {
    const f = factory();
    const gone = path.join(f.trees, 'gone');
    const ended = ws('ended', gone, { archived: true } as Partial<Workspace>);
    const marked = ws('marked', gone, { archived: true, kept: { why: 'Beluga couldn’t read its git state', at: 1 } } as Partial<Workspace>);
    const asked = ws('asked', f.tree('asked', { pushed: true }), { kept: { why: 'you kept it', at: 1 } } as Partial<Workspace>);
    const d = daemon([ended, marked, asked]);
    const out = await sweepResidue({ session: d.session, dir: f.dir });
    expect(out.removed).toEqual([]);
    expect([...d.kept]).toEqual([['marked', undefined]]);
    expect(f.left()).toEqual(['asked']);
  });

  it('kept with run_on_place keep: marked, never swept', async () => {
    const f = factory();
    const marks: string[] = [];
    f.tree('kept-run');
    const list = new ShortLived(path.join(f.dir, 'run-there.json'));
    const r = await runThere({ ready: async () => 'p', land: async () => 'kept-run', pathOf: () => path.join(f.trees, 'kept-run'), exec: async () => ({ ok: true, exitCode: 0 }), remove: async () => undefined, shortLived: list, hold, markKept: (id, why) => void marks.push(`${id}:${why}`) }, { token: 't', project: { name: 'app' }, from: 'x', command: 'ls', keep: true });
    expect(r.kept).toBe('kept-run');
    expect(marks).toEqual(['kept-run:you kept it']);
    expect(planResidue([{ id: 'kept-run', name: 'k', owner: 'm', archived: true, movedAway: true, keepAsked: true, busy: false }])).toEqual({ remove: [], keep: [{ id: 'kept-run', owner: 'm', name: 'k', why: 'you kept it' }], unmark: [] });
  });

  it('work still running, or still in progress there, is not touched', () => {
    expect(planResidue([
      { id: 'busy', name: 'b', owner: '', archived: true, movedAway: true, keepAsked: false, busy: true },
      { id: 'active', name: 'a', owner: '', archived: false, movedAway: false, keepAsked: false, busy: false },
      // Moved, but files of it could not: they are only here now.
      { id: 'part', name: 'p', owner: '', archived: true, movedAway: true, keepAsked: false, busy: false, keptWhy: '1 file' },
      { id: 'copy', name: 'c', owner: '', archived: false, movedAway: false, keepAsked: false, busy: false, shortLived: true },
    ])).toEqual({ remove: [], keep: [{ id: 'part', owner: '', name: 'p', why: '1 file' }], unmark: [] });
  });
});
