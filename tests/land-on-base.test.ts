import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Lander, landingWords, turnsEnded } from '../src/core/land-on-base.js';
import type { Session } from '../src/core/session.js';
import type { LogItem, Store } from '../src/core/store.js';
import { sessionControl } from '../src/external/adapters/session-control.js';
import { type LandResult, changedFiles, landOnto } from '../src/workspaces/land.js';
import type { Workspace } from '../src/workspaces/types.js';
import { waitFor } from './helpers.js';

/** Straight to main (BLG-973): a worktree's work lands on its base in the main folder, as a straight line. */

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

function commit(dir: string, file: string, text: string, message = `change ${file}`): void {
  writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', message);
}

/** A main checkout on main and a worktree on its own branch, made from it. */
function repo(): { main: string; tree: string } {
  const base = mkdtempSync(path.join(os.tmpdir(), 'beluga-land-'));
  const main = path.join(base, 'app');
  mkdirSync(main);
  sh(main, 'init', '-q', '-b', 'main');
  sh(main, 'config', 'user.email', 't@t');
  sh(main, 'config', 'user.name', 'Tess');
  commit(main, 'a.txt', 'one\ntwo\nthree\n', 'init');
  const tree = path.join(base, 'tree');
  sh(main, 'worktree', 'add', '-q', '-b', 'beluga/fix', tree, 'main');
  return { main, tree };
}

const read = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8');
const merges = (dir: string): string => sh(dir, 'rev-list', '--merges', '--count', 'main');

describe('landOnto', () => {
  it('fast-forwards the main folder to the worktree’s commits: no merge commit', async () => {
    const { main, tree } = repo();
    commit(tree, 'b.txt', 'new\n');
    expect(await landOnto(main, tree, 'main')).toEqual({ ok: true, landed: 1 });
    expect(read(main, 'b.txt')).toBe('new\n');
    expect(sh(main, 'rev-parse', 'main')).toBe(sh(tree, 'rev-parse', 'HEAD'));
    expect(merges(main)).toBe('0');
  });

  it('main moved on meanwhile: the branch is rebased onto it, and main stays a straight line', async () => {
    const { main, tree } = repo();
    commit(main, 'c.txt', 'theirs\n');
    commit(tree, 'b.txt', 'mine\n');
    expect(await landOnto(main, tree, 'main')).toEqual({ ok: true, landed: 1 });
    expect([read(main, 'b.txt'), read(main, 'c.txt')]).toEqual(['mine\n', 'theirs\n']);
    expect(merges(main)).toBe('0');
    expect(sh(main, 'rev-list', '--count', 'main')).toBe('3');
  });

  it('a conflict with what landed meanwhile leaves both as they were', async () => {
    const { main, tree } = repo();
    commit(main, 'a.txt', 'one\nTWO\nthree\n');
    commit(tree, 'a.txt', 'one\n2\nthree\n');
    const before = sh(tree, 'rev-parse', 'HEAD');
    const mainBefore = sh(main, 'rev-parse', 'HEAD');
    expect(await landOnto(main, tree, 'main')).toEqual({ ok: false, reason: 'conflict', files: ['a.txt'] });
    expect(sh(tree, 'rev-parse', 'HEAD')).toBe(before);
    expect(sh(tree, 'status', '--porcelain')).toBe('');
    expect(sh(main, 'rev-parse', 'HEAD')).toBe(mainBefore);
  });

  it('your own changes in the main folder are never touched: the same file stops it, another one doesn’t', async () => {
    const { main, tree } = repo();
    commit(tree, 'a.txt', 'one\n2\nthree\n');
    writeFileSync(path.join(main, 'a.txt'), 'mine, unsaved\n');
    expect(await landOnto(main, tree, 'main')).toEqual({ ok: false, reason: 'dirty', files: ['a.txt'] });
    expect(read(main, 'a.txt')).toBe('mine, unsaved\n');
    // Your edit is elsewhere: it lands, and your edit stays.
    sh(main, 'checkout', '--', 'a.txt');
    writeFileSync(path.join(main, 'notes.txt'), 'scratch\n');
    expect((await landOnto(main, tree, 'main')).ok).toBe(true);
    expect([read(main, 'a.txt'), read(main, 'notes.txt')]).toEqual(['one\n2\nthree\n', 'scratch\n']);
  });

  it('a new file the work adds, already there untracked in the main folder, stops it', async () => {
    const { main, tree } = repo();
    commit(tree, 'b.txt', 'theirs\n');
    writeFileSync(path.join(main, 'b.txt'), 'mine\n');
    expect(await landOnto(main, tree, 'main')).toEqual({ ok: false, reason: 'dirty', files: ['b.txt'] });
  });

  it('the main folder on another branch: says so', async () => {
    const { main, tree } = repo();
    commit(tree, 'b.txt', 'x\n');
    sh(main, 'checkout', '-q', '-b', 'other');
    expect(await landOnto(main, tree, 'main')).toMatchObject({ ok: false, reason: 'wrong_branch', current: 'other', expected: 'main' });
  });

  it('reads renames from git status -z', () => {
    expect(changedFiles(' M a.txt\0R  new.txt\0old.txt\0?? b.txt\0')).toEqual(['a.txt', 'new.txt', 'old.txt', 'b.txt']);
  });
});

describe('when a turn ends', () => {
  const card = (over: Partial<Extract<LogItem, { type: 'agent' }>>): LogItem => ({ id: 'r1', type: 'agent', owner: 'me', requestId: 'q1', requester: 'me', status: 'started', text: '', ts: 0, channel: 'ws:w1', subagents: [], ...over }) as LogItem;

  it('a run of yours that finished well, with nothing else running there', () => {
    expect(turnsEnded([card({})], [card({ status: 'done' })], 'me')).toEqual(['ws:w1']);
  });

  it('not one that failed or was stopped, a friend’s, a chat outside worktrees, or with more waiting', () => {
    expect(turnsEnded([card({})], [card({ status: 'error' })], 'me')).toEqual([]);
    // A task in the main folder itself reads its files after a stopped turn too.
    expect(turnsEnded([card({})], [card({ status: 'error' })], 'me', true)).toEqual(['ws:w1']);
    expect(turnsEnded([card({ owner: 'friend' })], [card({ owner: 'friend', status: 'done' })], 'me')).toEqual([]);
    expect(turnsEnded([card({ channel: 'room' })], [card({ channel: 'room', status: 'done' })], 'me')).toEqual([]);
    const queued = card({ id: 'r2', requestId: 'q2', status: 'queued' });
    expect(turnsEnded([card({}), queued], [card({ status: 'done' }), queued], 'me')).toEqual([]);
  });
});

describe('the lander', () => {
  type Card = Extract<LogItem, { type: 'agent' }>;
  const card = (status: Card['status'], id = 'r1'): LogItem => ({ id, type: 'agent', owner: 'me', requestId: id, requester: 'me', status, text: '', ts: 0, channel: 'ws:w1', subagents: [] }) as unknown as LogItem;
  const worktree = { id: 'w1', kind: 'worktree', branch: 'beluga/fix', landOnBase: true } as Workspace;

  function setup(results: LandResult[], ws: Workspace = worktree) {
    let state = { log: [card('started')] as LogItem[], selfId: 'me' };
    const listeners: Array<() => void> = [];
    const said: string[] = [];
    const asked: string[] = [];
    const lands: string[] = [];
    const solved: string[] = [];
    const store = {
      getState: () => state,
      subscribe: (l: () => void) => (listeners.push(l), () => undefined),
      dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')),
    } as unknown as Store;
    const lander = new Lander({
      store,
      find: () => ws,
      land: async (id) => (lands.push(id), results.shift() ?? { ok: true, landed: 0 }),
      target: () => 'main',
      hasPr: () => false,
      toast: () => undefined,
      askClaude: (prompt) => void asked.push(prompt),
      ensureLoaded: () => undefined,
      landed: () => undefined,
      solvePlastic: async (id) => void solved.push(id),
    });
    const step = async (log: LogItem[]): Promise<void> => {
      state = { ...state, log };
      for (const l of listeners) l();
      await new Promise((r) => setTimeout(r, 0));
    };
    return { step, said, asked, lands, solved, lander };
  }

  it('a pending changes task whose clash with the owner’s file can’t be merged says why in its chat (B22-11)', async () => {
    const said: string[] = [];
    const store = { getState: () => ({ log: [], selfId: 'me' }), subscribe: () => () => undefined, dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')) } as unknown as Store;
    const lander = new Lander({
      store,
      find: () => ({ ...worktree, name: 'jump', branch: undefined, landOnBase: false, plasticTask: { rep: 'game@example.com', pendingMode: { laid: {} } } }) as unknown as Workspace,
      land: async () => ({ ok: false, reason: 'dirty', files: ['sprites/coin.png'] }),
      target: () => '/main',
      hasPr: () => false,
      toast: () => undefined,
      askClaude: () => undefined,
      ensureLoaded: () => undefined,
      landed: () => undefined,
      solvePlastic: async () => 'sprites/coin.png changed in jump and in the main folder and can’t be merged as text',
    });
    expect(await lander.land('w1')).toMatchObject({ solving: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(said).toEqual(['Not put in the main folder: sprites/coin.png changed in jump and in the main folder and can’t be merged as text']);
  });

  it('two Straight to P tasks ending at once: the one only behind is brought in again, not stopped (B22-12)', async () => {
    const said: string[] = [];
    const store = { getState: () => ({ log: [], selfId: 'me' }), subscribe: () => () => undefined, dispatch: (a: { type: string; text?: string }) => void (a.type === 'system' && said.push(a.text ?? '')) } as unknown as Store;
    let solves = 0;
    const results: LandResult[] = [{ ok: false, reason: 'conflict', files: [] }, { ok: false, reason: 'conflict', files: [] }, { ok: true, landed: 1 }];
    const lander: Lander = new Lander({
      store,
      find: () => ({ ...worktree, name: 'jump', branch: undefined, landOnBase: true, plasticTask: { rep: 'game@example.com', baseCs: 1, workspace: 'w' } }) as unknown as Workspace,
      land: async () => results.shift()!,
      target: () => '/main',
      hasPr: () => false,
      toast: () => undefined,
      askClaude: () => undefined,
      ensureLoaded: () => undefined,
      landed: () => undefined,
      // As bringParentIn does, it lands again after the current landing is over.
      solvePlastic: async (id) => (solves++, await new Promise((r) => setTimeout(r, 0)), void (await lander.land(id)), undefined),
    });
    await lander.land('w1');
    await vi.waitFor(() => expect(results.length).toBe(0));
    expect(solves).toBe(2);
    expect(said.some((t) => /same lines/.test(t))).toBe(false);
    expect(said).toContain('Above this line was merged into /main.');
  });

  it('a wait on a pending changes task ends after its files are in the main folder, not when its turn ends (B2-129)', async () => {
    let state = { log: [card('started')] as LogItem[], selfId: 'me', projects: [], approvals: [], questions: [] };
    const listeners: Array<() => void> = [];
    const store = { getState: () => state, subscribe: (l: () => void) => (listeners.push(l), () => undefined), dispatch: () => undefined } as unknown as Store;
    const main = new Set<string>();
    let copy!: () => void;
    const lander = new Lander({
      store,
      find: () => ({ ...worktree, name: 'jump', branch: undefined, plasticTask: { rep: 'game@example.com', pendingMode: { laid: {} } } }) as unknown as Workspace,
      // The copy to the main folder takes a while.
      land: () => new Promise<LandResult>((done) => (copy = () => (main.add('Jump.cs'), done({ ok: true, landed: 1, pending: true })))),
      target: () => '/main',
      hasPr: () => false,
      toast: () => undefined,
      askClaude: () => undefined,
      ensureLoaded: () => undefined,
      landed: () => undefined,
    });
    const control = sessionControl({ store, workspaces: { landing: (id: string) => lander.busy(id) } } as unknown as Session);
    // What the main folder holds at the moment the wait would say completed.
    const waited = waitFor(() => control.run('w1').status === 'completed' && [...main]);
    state = { ...state, log: [card('done')] };
    for (const l of listeners) l();
    // The turn is over, its files are not there yet: still running.
    expect(control.run('w1')).toMatchObject({ status: 'running', chatBusy: true });
    expect(control.run('w1', 'r1')).toMatchObject({ status: 'completed', chatBusy: true });
    copy();
    expect(await waited).toEqual(['Jump.cs']);
  });

  it('a conflict asks the agent to rebase once; a second in a row stops with a line in the chat', async () => {
    const conflict: LandResult = { ok: false, reason: 'conflict', files: ['a.ts'] };
    const t = setup([conflict, conflict]);
    await t.step([card('done')]);
    expect(t.asked).toHaveLength(1);
    await t.step([card('done'), card('started', 'r2')]);
    await t.step([card('done'), card('done', 'r2')]);
    expect(t.asked).toHaveLength(1);
    expect(t.said.at(-1)).toContain('Didn’t land on main');
  });

  it('a Plastic task’s conflict is never a git rebase: Beluga brings the branch in for its agent to solve, once in a row (B2-82)', async () => {
    const conflict: LandResult = { ok: false, reason: 'conflict', files: ['main.tscn'] };
    const t = setup([conflict, conflict], { ...worktree, branch: '/main/fix', plasticTask: { rep: 'game@example.com' } } as Workspace);
    await t.step([card('done')]);
    expect(t.solved).toEqual(['w1']);
    expect(t.asked).toEqual([]);
    await t.step([card('done'), card('started', 'r2')]);
    await t.step([card('done'), card('done', 'r2')]);
    expect(t.solved).toEqual(['w1']);
    expect(landingWords({ ok: true, landed: 1 }, '/main', false, true)?.text).not.toMatch(/push|Commit/i);
  });

  it('a pending changes task that is behind in a file it changed is brought up to date by Beluga, once; a second refusal is said (B2-102)', async () => {
    const behind: LandResult = { ok: false, reason: 'moved', files: ['player.gd'], newer: 'main' };
    const t = setup([behind, behind], { ...worktree, name: 'speed', branch: undefined, base: '/main', plasticTask: { rep: 'game@example.com', pendingMode: { laid: {} } } } as unknown as Workspace);
    await t.step([card('done')]);
    expect(t.solved).toEqual(['w1']);
    expect(t.said).toEqual([]);
    await t.step([card('done'), card('started', 'r2')]);
    await t.step([card('done'), card('done', 'r2')]);
    expect(t.solved).toEqual(['w1']);
    expect(t.said.at(-1)).toMatch(/player\.gd/);
  });

  it('a worktree that isn’t Straight to main is left alone', async () => {
    const t = setup([], { ...worktree, landOnBase: undefined });
    await t.step([card('done')]);
    expect(t.lands).toEqual([]);
  });
});
