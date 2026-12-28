import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store, initialState } from '../src/core/store.js';
import type { PullRequest } from '../src/core/work-store.js';
import type { NoticeEvent } from '../src/core/notify.js';
import type { WorkspaceController } from '../src/core/workspace-controller.js';
import {
  PR_ASKED_FOR_MS,
  PR_CHECKING_MS,
  PR_FAST_MS,
  PR_SLOW_MS,
  Workbench,
  mergedLineDue,
  prCadence,
} from '../src/core/workbench.js';
import { parseChecks, parsePrList, remoteRef } from '../src/workspaces/pr.js';

/** Shaped like real `gh pr list --state all --json number,url,state,title,isDraft,statusCheckRollup,reviewDecision,headRefName` output. */
const GH_LIST = [
  {
    headRefName: 'klaud/auth',
    isDraft: false,
    number: 70,
    reviewDecision: '',
    state: 'OPEN',
    statusCheckRollup: [
      { __typename: 'CheckRun', completedAt: '2026-10-21T21:21:02Z', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/actions/runs/1/job/11', name: 'test', startedAt: '2026-10-21T21:19:55Z', status: 'COMPLETED', workflowName: 'CI' },
      { __typename: 'CheckRun', completedAt: '0001-01-01T00:00:00Z', conclusion: '', detailsUrl: 'https://github.com/o/r/actions/runs/2/job/22', name: 'mac', startedAt: '2026-10-21T21:20:00Z', status: 'IN_PROGRESS', workflowName: 'Mac app' },
      { __typename: 'StatusContext', context: 'ci/vercel', state: 'PENDING', targetUrl: 'https://vercel.com/x', startedAt: '2026-10-21T21:19:00Z' },
    ],
    title: 'Add auth',
    url: 'https://github.com/o/r/pull/70',
  },
  { headRefName: 'klaud/auth', isDraft: false, number: 61, reviewDecision: '', state: 'CLOSED', statusCheckRollup: [], title: 'Old try', url: 'https://github.com/o/r/pull/61' },
  { headRefName: 'klaud/old', isDraft: false, number: 50, reviewDecision: 'APPROVED', state: 'MERGED', statusCheckRollup: [], title: 'Old', url: 'https://github.com/o/r/pull/50' },
  { headRefName: 'klaud/old', isDraft: false, number: 55, reviewDecision: '', state: 'CLOSED', statusCheckRollup: [], title: 'Old again', url: 'https://github.com/o/r/pull/55' },
];

describe('parseChecks', () => {
  it('keeps each check with its name, state, conclusion, link and times', () => {
    expect(parseChecks(GH_LIST[0]!.statusCheckRollup)).toEqual([
      { name: 'test', workflow: 'CI', state: 'completed', conclusion: 'success', url: 'https://github.com/o/r/actions/runs/1/job/11', startedAt: '2026-10-21T21:19:55Z', completedAt: '2026-10-21T21:21:02Z' },
      { name: 'mac', workflow: 'Mac app', state: 'in_progress', url: 'https://github.com/o/r/actions/runs/2/job/22', startedAt: '2026-10-21T21:20:00Z' },
      { name: 'ci/vercel', state: 'in_progress', url: 'https://vercel.com/x', startedAt: '2026-10-21T21:19:00Z' },
    ]);
  });
});

describe('parsePrList', () => {
  it("picks each branch's open PR, or else its newest", () => {
    const prs = parsePrList(JSON.stringify(GH_LIST))!;
    expect([...prs.keys()]).toEqual(['klaud/auth', 'klaud/old']);
    expect(prs.get('klaud/auth')).toMatchObject({ number: 70, state: 'OPEN', checks: 'pending' });
    expect(prs.get('klaud/old')).toMatchObject({ number: 55, state: 'CLOSED' });
  });
});

describe('prCadence', () => {
  const open: PullRequest = { number: 1, url: 'u', state: 'OPEN', title: 'T', draft: false, checks: 'passing' };
  it('looks every 15s while checks run, 60s otherwise, never once merged or closed', () => {
    expect(prCadence({ ...open, checks: 'pending' }, undefined, 0)).toBe(PR_FAST_MS);
    expect(prCadence(open, undefined, 0)).toBe(PR_SLOW_MS);
    expect(prCadence(undefined, undefined, 0)).toBe(PR_SLOW_MS);
    // Your agent was asked for a PR: looked at often until it shows up, for a while.
    expect(prCadence(undefined, undefined, 1000, 0)).toBe(PR_CHECKING_MS);
    expect(prCadence(undefined, undefined, PR_ASKED_FOR_MS + 1, 0)).toBe(PR_SLOW_MS);
    expect(prCadence(open, undefined, 1000, 0)).toBe(PR_SLOW_MS);
    expect(prCadence({ ...open, state: 'MERGED' }, undefined, 0)).toBeUndefined();
    expect(prCadence({ ...open, state: 'CLOSED' }, undefined, 0)).toBeUndefined();
  });
});

describe('remoteRef', () => {
  it("reads a linked worktree's remote-tracking ref, which moves when it's pushed", async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-ref-')));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString().trim();
    execFileSync('git', ['init', '--bare', '-q', '-b', 'main', path.join(base, 'origin.git')]);
    const dir = path.join(base, 'app');
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    writeFileSync(path.join(dir, 'a'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'one');
    git(dir, 'remote', 'add', 'origin', path.join(base, 'origin.git'));
    const wt = path.join(base, 'wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'klaud/x', wt);
    expect(await remoteRef(wt, 'klaud/x')).toBeUndefined();
    git(wt, 'push', '-q', '-u', 'origin', 'klaud/x');
    const first = await remoteRef(wt, 'klaud/x');
    expect(first).toBe(git(wt, 'rev-parse', 'HEAD'));
    writeFileSync(path.join(wt, 'a'), '2');
    git(wt, 'commit', '-qam', 'two');
    git(wt, 'push', '-q');
    expect(await remoteRef(wt, 'klaud/x')).toBe(git(wt, 'rev-parse', 'HEAD'));
    expect(await remoteRef(wt, 'klaud/x')).not.toBe(first);
    // The main checkout (a .git folder) reads the same refs.
    expect(await remoteRef(dir, 'klaud/x')).toBe(git(wt, 'rev-parse', 'HEAD'));
    // After `git gc` / `git pack-refs` the ref lives only in packed-refs.
    git(dir, 'pack-refs', '--all');
    expect(existsSync(path.join(dir, '.git', 'refs', 'remotes', 'origin', 'klaud', 'x'))).toBe(false);
    expect(await remoteRef(wt, 'klaud/x')).toBe(git(wt, 'rev-parse', 'HEAD'));
    expect(await remoteRef(wt, 'klaud/y')).toBeUndefined();
  });
});

/** A Workbench over fake worktrees, a fake gh and a hand-moved clock. */
function bench(worktrees: Array<{ id: string; branch: string; project?: string; ahead?: number; path?: string }>, more: Partial<ConstructorParameters<typeof Workbench>[0]> = {}) {
  const store = new Store(initialState('t', 'ask'));
  const workspaces: Array<{ id: string; name: string; kind: string; branch: string; path: string; projectId: string; status: { changed: number; ahead: number; behind: number }; mergeSaid?: number; mergedHead?: string }> = worktrees.map((w) => ({ id: w.id, name: w.id, kind: 'worktree', branch: w.branch, path: w.path ?? `/code/${w.id}`, projectId: w.project ?? 'p1', status: { changed: 0, ahead: w.ahead ?? 1, behind: 0 } }));
  const projects = [...new Set(workspaces.map((w) => w.projectId))];
  const manager = {
    list: projects.map((id) => ({ id, workspaces: workspaces.filter((w) => w.projectId === id) })),
    find: (id: string) => workspaces.find((w) => w.id === id),
    markMerged: async (id: string) => Object.assign(workspaces.find((w) => w.id === id)!, { mergedHead: 'merged-head' }),
    setMergeSaid: (id: string, number: number) => Object.assign(workspaces.find((w) => w.id === id)!, { mergeSaid: number }),
    setMergedHead: (id: string, head: string) => {
      const ws = workspaces.find((w) => w.id === id)!;
      if (ws.mergedHead === head) return false;
      ws.mergedHead = head;
      return true;
    },
  };
  const recounted: string[] = [];
  const loaded: string[] = [];
  const remote: Record<string, string | undefined> = {};
  const gh = new Map<string, PullRequest>();
  const calls: string[] = [];
  let running = 0;
  let most = 0;
  const notices: NoticeEvent[] = [];
  const clock = { now: 1_000_000 };
  const slow = async <T>(value: T): Promise<T> => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return value;
  };
  const wb = new Workbench({
    store,
    controller: { manager, ensureLoaded: (id: string) => void loaded.push(id), refresh: async () => undefined, refreshWorkspace: async (dir: string) => void recounted.push(dir) } as unknown as WorkspaceController,
    notify: (e) => void notices.push(e),
    toast: () => undefined,
    intend: () => undefined,
    askClaude: () => undefined,
    setPrefs: () => undefined,
    hasGh: async () => true,
    findPr: async (dir, branch) => (calls.push(`view ${branch}`), slow(gh.get(branch))),
    listPrs: async (dir) => (calls.push(`list ${dir}`), slow({ prs: new Map(gh), full: false })),
    remoteRef: (_dir, branch) => remote[branch],
    mergeHow: async () => ({ method: 'rebase', commits: 2 }),
    now: () => clock.now,
    ...more,
  });
  store.dispatch({ type: 'gh', ok: true });
  const merged = (id: string) => store.getState().log.filter((l) => l.channel === `ws:${id}` && l.type === 'system' && l.merged);
  return { wb, store, gh, calls, remote, notices, clock, loaded, merged, recounted, workspaces, most: () => most, prs: () => store.getState().prs };
}

const pr = (number: number, more: Partial<PullRequest> = {}): PullRequest => ({ number, url: `u/${number}`, state: 'OPEN', title: `PR ${number}`, draft: false, checks: 'passing', ...more });

describe('PR polling', () => {
  it('asks once per project with several worktrees, three calls at a time', async () => {
    const b = bench([
      { id: 'a', branch: 'klaud/a' },
      { id: 'b', branch: 'klaud/b' },
      ...['c', 'd', 'e', 'f'].map((id) => ({ id, branch: `klaud/${id}`, project: `solo-${id}` })),
    ]);
    b.gh.set('klaud/a', pr(1));
    b.gh.set('klaud/c', pr(3));
    await b.wb.refreshPrs();
    expect(b.calls.filter((c) => c.startsWith('list'))).toEqual(['list /code/a']);
    expect(b.calls.filter((c) => c.startsWith('view')).sort()).toEqual(['view klaud/c', 'view klaud/d', 'view klaud/e', 'view klaud/f']);
    expect(b.most()).toBe(3);
    expect(b.prs().a?.number).toBe(1);
    expect(b.prs().b).toBeUndefined();
    expect(b.prs().c?.number).toBe(3);
  });

  it('looks at pending PRs every 15s, open ones every 60s, merged ones never', async () => {
    const b = bench([
      { id: 'run', branch: 'klaud/run', project: 'x' },
      { id: 'idle', branch: 'klaud/idle', project: 'y' },
      { id: 'done', branch: 'klaud/done', project: 'z' },
    ]);
    b.gh.set('klaud/run', pr(1, { checks: 'pending' }));
    b.gh.set('klaud/idle', pr(2));
    b.gh.set('klaud/done', pr(3, { state: 'MERGED' }));
    await b.wb.refreshPrs();
    b.calls.length = 0;
    const tick = async (ms: number) => {
      b.clock.now += ms;
      await b.wb.pollPrs();
    };
    await tick(5_000);
    expect(b.calls).toEqual([]);
    await tick(10_000);
    expect(b.calls).toEqual(['view klaud/run']);
    b.calls.length = 0;
    for (let i = 0; i < 9; i++) await tick(5_000); // 60s since the first look
    expect(b.calls.filter((c) => c === 'view klaud/run')).toHaveLength(3);
    expect(b.calls.filter((c) => c === 'view klaud/idle')).toHaveLength(1);
    expect(b.calls).not.toContain('view klaud/done');
  });

  it('says merged or closed once, even if gh flickers', async () => {
    const b = bench([{ id: 'a', branch: 'klaud/a' }]);
    b.gh.set('klaud/a', pr(1));
    await b.wb.refreshPrs();
    b.gh.set('klaud/a', pr(1, { state: 'CLOSED' }));
    await b.wb.refreshPrs('a');
    b.gh.set('klaud/a', pr(1));
    await b.wb.refreshPrs('a');
    b.gh.set('klaud/a', pr(1, { state: 'CLOSED' }));
    await b.wb.refreshPrs('a');
    expect(b.notices.map((n) => n.title)).toEqual(['PR #1 was closed without merging']);
  });
});

describe('mergedLineDue', () => {
  const open = pr(5);
  const merged = pr(5, { state: 'MERGED', mergedAt: 2_000 });
  it('says a PR seen merging once, and nothing for one still open or already said', () => {
    expect(mergedLineDue(merged, open, false, undefined, 9_000)).toBe(true);
    expect(mergedLineDue(open, open, false, undefined, 0)).toBe(false);
    expect(mergedLineDue(pr(5, { state: 'CLOSED' }), open, false, undefined, 0)).toBe(false);
    expect(mergedLineDue(merged, open, false, 5, 0)).toBe(false);
    // An older PR said doesn't stop a newer one.
    expect(mergedLineDue(pr(6, { state: 'MERGED' }), pr(6), false, 5, 9_000)).toBe(true);
  });
});

describe('the merged line in the chat', () => {
  it('shows once when an open PR merges, however it merged', async () => {
    const b = bench([{ id: 'a', branch: 'klaud/a', project: 'x' }]);
    b.gh.set('klaud/a', pr(4));
    await b.wb.refreshPrs();
    expect(b.merged('a')).toEqual([]);
    b.gh.set('klaud/a', pr(4, { state: 'MERGED', mergedAt: b.clock.now }));
    await b.wb.refreshPrs('a');
    expect(b.merged('a')).toEqual([expect.objectContaining({ text: 'Above this line was merged into origin/main in PR #4 (rebased, 2 commits).', merged: { into: 'origin/main', number: 4, url: 'u/4', method: 'rebase', commits: 2 } })]);
    expect(b.loaded).toEqual(['a']);
    await b.wb.refreshPrs('a');
    await b.wb.refreshPrs();
    expect(b.merged('a')).toHaveLength(1);
  });
});

