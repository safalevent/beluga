import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { branchState, prBlocker } from '../src/core/branch-state.js';
import { Store, initialState } from '../src/core/store.js';
import type { PrCheck, PullRequest } from '../src/core/work-store.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import { Workbench } from '../src/core/workbench.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/**
 * What an open PR needs next, said plainly (BLG-753): Push when this worktree has commits the PR
 * doesn't (GitHub's checks and conflicts are for an older commit), Resolve Conflicts (never a bare
 * "Resolve"), Checks running while they run, and Re-run Failed Checks beside Fix Checks.
 */

type ExecCb = (err: Error | null, stdout: string, stderr: string) => void;
const exec = vi.hoisted(() => ({ calls: [] as Array<{ cmd: string; args: string[]; cwd?: string }> }));
// What the engine starts on Windows goes through another thread, where this mock isn't.
vi.mock('../src/core/proc.js', () => import('node:child_process'));
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  execFile: (cmd: string, args: string[], opts: { cwd?: string }, cb: ExecCb) => {
    exec.calls.push({ cmd, args, cwd: opts.cwd });
    queueMicrotask(() => cb(null, '', ''));
  },
}));
const { parsePr } = await import('../src/workspaces/pr.js');

const ws = (over: Partial<Workspace> = {}): Workspace => ({ id: 'w1', projectRoot: '/r', projectId: 'p1', name: 'w', path: '/r/w', kind: 'worktree', createdAt: 0, branch: 'feat/x', base: 'main', external: false, status: { changed: 0, ahead: 2, behind: 0 }, ...over });
const project = (w: Workspace): Project => ({ id: 'p1', name: 'app', root: '/r', base: 'main', workspaces: [w] });
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({ number: 366, url: 'https://github.com/o/r/pull/366', state: 'OPEN', title: 't', draft: false, checks: 'passing', ...over });
const at = (w: Workspace, p?: PullRequest) => branchState({ projects: [project(w)], gh: true, prs: p ? { [w.id]: p } : {}, conflicts: {} }, w)!;
const run = (name: string, state: PrCheck['state'], conclusion?: string, id = 1): PrCheck => ({ name, state, ...(conclusion ? { conclusion } : {}), url: `https://github.com/o/r/actions/runs/${id}/job/${name.length}` });
/** Pushed: no commits that are on no remote. */
const pushed = ws();
/** Two fixes committed here, not pushed yet. */
const fixedHere = ws({ status: { changed: 0, ahead: 4, behind: 0, unpushed: 2 } });

describe('an open PR’s blocker', () => {
  it('commits here the PR doesn’t have come first, before what GitHub says about an older commit', () => {
    expect(prBlocker(pr({ conflicts: true, checks: 'failing' }), fixedHere)).toBe('push');
    expect(prBlocker(pr({ conflicts: true, checks: 'failing' }), pushed)).toBe('resolve_pr');
    expect(prBlocker(pr({ checks: 'failing', checkRuns: [run('test', 'completed', 'failure'), run('e2e', 'in_progress')] }), pushed)).toBe('checks_running');
    expect(prBlocker(pr({ checks: 'failing', checkRuns: [run('test', 'completed', 'failure')] }), pushed)).toBe('fix_checks');
    expect(prBlocker(pr({ checks: 'pending' }), pushed)).toBeUndefined();
    expect(prBlocker(pr({ state: 'MERGED' }), fixedHere)).toBeUndefined();
    expect(prBlocker(undefined, fixedHere)).toBeUndefined();
  });
});

describe('branchState: the PR’s next step in plain words', () => {
  it('gh’s word on a fork’s PR says whose fork, its branch there, and whether maintainers may push (BLG-948)', () => {
    const raw = { number: 488, url: 'u', state: 'OPEN', headRefName: 'feat/share', isCrossRepository: true, maintainerCanModify: false, headRepository: { name: 'beluga' }, headRepositoryOwner: { login: 'rstagi' } };
    expect(parsePr(JSON.stringify(raw))?.fork).toEqual({ owner: 'rstagi', repo: 'beluga', branch: 'feat/share', canPush: false });
    expect(parsePr(JSON.stringify({ ...raw, maintainerCanModify: true }))?.fork?.canPush).toBe(true);
    // Its own repository's PR, or one gh wasn't asked about: no fork.
    expect(parsePr(JSON.stringify({ ...raw, isCrossRepository: false }))).not.toHaveProperty('fork');
    expect(parsePr(JSON.stringify({ number: 1, url: 'u', state: 'OPEN' }))).not.toHaveProperty('fork');
  });

  it('a PR GitHub is still checking is never a green Squash and Merge that turns into Resolve Conflicts', () => {
    const unknown = parsePr(JSON.stringify({ number: 366, url: 'u', state: 'OPEN', mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }))!;
    expect(unknown.mergeState).toBe('checking');
    const b = at(pushed, unknown);
    expect([b.kind, b.label, b.tone]).toEqual(['checking', 'Checking', 'wait']);
    expect(b.steps.map((s) => s.id)).not.toContain('merge_pr');
    // Once GitHub knows, it says which: clean is Ready, conflicting is Conflicts.
    expect(parsePr(JSON.stringify({ number: 366, url: 'u', state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }))).not.toHaveProperty('mergeState');
    expect(parsePr(JSON.stringify({ number: 366, url: 'u', state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }))).toMatchObject({ conflicts: true });
    expect(parsePr(JSON.stringify({ number: 366, url: 'u', state: 'OPEN', mergeable: 'UNKNOWN', mergeStateStatus: 'BLOCKED' }))?.mergeState).toBe('blocked');
  });
});

/** A Workbench with one worktree whose PR lives in a stubbed GitHub. */
function bench(start: PullRequest, opts: { pushFails?: Error; dir?: string } = {}) {
  const store = new Store(initialState('t', 'ask'));
  const w: Record<string, unknown> = { id: 'auth', name: 'auth', kind: 'worktree', branch: 'klaud/auth', path: opts.dir ?? '/code/auth', projectId: 'p1', status: { changed: 0, ahead: 2, behind: 0, unpushed: 2 } };
  const manager = {
    list: [{ id: 'p1', workspaces: [w] }],
    find: (id: string) => (id === w.id ? w : undefined),
    leavePull: async () => {
      w.branch = 'beluga/auth';
      return 'beluga/auth';
    },
  };
  const opened: Array<{ base: string; head: string; title: string; body: string }> = [];
  let github = start;
  const pushes: string[] = [];
  const forkPushes: string[] = [];
  const reruns: number[] = [];
  const toasts: Array<{ text: string; level?: string }> = [];
  let refreshed = 0;
  const wb = new Workbench({
    store,
    controller: { manager, refresh: async () => void refreshed++ } as unknown as WorkspaceController,
    notify: () => undefined,
    toast: (text, level) => void toasts.push({ text, level }),
    intend: () => undefined,
    askClaude: () => undefined,
    setPrefs: () => undefined,
    hasGh: async () => true,
    findPr: async () => github,
    remoteRef: () => undefined,
    pushToFork: async (_dir, fork, pull) => void forkPushes.push(`${fork.owner}/${fork.repo}:${fork.branch}#${pull}`),
    pushForPr: async (_dir, head) => {
      if (opts.pushFails) throw opts.pushFails;
      pushes.push(head);
      github = { ...github, checks: 'pending', checkRuns: [] };
      return 'pushed';
    },
    rerunFailed: async (_dir, id) => void reruns.push(id),
    createPr: async (_dir, made) => {
      opened.push({ base: made.base, head: made.head, title: made.title, body: made.body });
      return pr({ number: 77, title: made.title });
    },
  });
  store.dispatch({ type: 'gh', ok: true });
  store.dispatch({ type: 'pr', id: 'auth', pr: start });
  return { wb, store, opened, pushes, forkPushes, reruns, toasts, setGithub: (p: PullRequest) => void (github = p), refreshed: () => refreshed, pr: () => store.getState().prs.auth };
}

describe('Workbench.pushPr / rerunChecks', () => {
  it('a fork’s PR checked out here (BLG-756) isn’t pushed to origin: its branch lives on the fork', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-fork-pull-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[branch "klaud/auth"]\n\tremote = origin\n\tmerge = refs/pull/9/head\n');
      const b = bench(pr({ number: 9, checks: 'failing' }), { dir });
      const out = await b.wb.pushPr('auth');
      expect(out.ok).toBe(false);
      expect(out.message).toBe('PR #9’s fork doesn’t let maintainers push to PR #9. Open Your Own PR puts your commits on a new pull request, with #9’s');
      expect(b.pushes).toEqual([]);
      expect(b.forkPushes).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const forkDir = (n: number): string => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-fork-pull-'));
    mkdirSync(path.join(dir, '.git'));
    writeFileSync(path.join(dir, '.git', 'config'), `[branch "klaud/auth"]\n\tremote = origin\n\tmerge = refs/pull/${n}/head\n`);
    return dir;
  };

  it('a fork that lets maintainers edit its PR gets the push on its own branch (BLG-948)', async () => {
    const dir = forkDir(9);
    try {
      const b = bench(pr({ number: 9, fork: { owner: 'rstagi', repo: 'app', branch: 'feat/share', canPush: true } }), { dir });
      expect(await b.wb.pushPr('auth')).toEqual({ ok: true, message: 'Pushed to rstagi’s fork: PR #9’s checks run again' });
      expect(b.forkPushes).toEqual(['rstagi/app:feat/share#9']);
      expect(b.pushes).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
