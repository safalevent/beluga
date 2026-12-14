import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unpushedCommits } from '../src/workspaces/git.js';
import { mergedPrHeadIs } from '../src/workspaces/pr.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { deletesSettled } from '../src/workspaces/others.js';
import { lossWords } from '../src/shared/threads.js';

// BLG-1315: a branch whose work reached main (squashed, rebased, pushed under another name) is no work
// "pushed nowhere", even once its remote branch is gone and main changed those lines again.

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();
const lines = (dir: string, file: string, rows: readonly string[]) => writeFileSync(path.join(dir, file), `${rows.join('\n')}\n`);
const commitAll = (dir: string, msg: string) => {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-m', msg);
};

let base: string;
let repo: string;
/** Another clone: GitHub's side, where pull requests merge. */
let hub: string;
let mgr: WorkspaceManager;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-landed-')));
  const origin = path.join(base, 'app.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '-b', 'main');
  lines(repo, 'README.md', ['init']);
  lines(repo, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom']);
  commitAll(repo, 'init');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-u', 'origin', 'main');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  hub = path.join(base, 'hub');
  execFileSync('git', ['clone', '-q', origin, hub], { stdio: 'pipe' });
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  mgr.mergedPrAtHead = async () => false;
  await mgr.refresh();
});

afterEach(async () => {
  await deletesSettled();
  rmSync(base, { recursive: true, force: true });
});

const project = () => mgr.list.find((p) => p.root)!;
const tipOf = (dir: string) => sh(dir, 'rev-parse', 'HEAD').trim();

/** On GitHub's side: fetch the pushed branch, squash it into main as one commit, push main and delete the branch. */
const squashOnHub = (remoteBranch: string) => {
  sh(hub, 'fetch', '-q', 'origin');
  sh(hub, 'checkout', '-q', 'main');
  sh(hub, 'pull', '-q', '--ff-only', 'origin', 'main');
  sh(hub, 'merge', '--squash', `origin/${remoteBranch}`);
  sh(hub, 'commit', '-m', `squash ${remoteBranch} (#476)`);
  sh(hub, 'push', '-q', 'origin', 'main', `:${remoteBranch}`);
};

/** A later pull request on main, made on GitHub's side. */
const laterOnHub = (file: string, rows: readonly string[], msg: string) => {
  sh(hub, 'pull', '-q', '--ff-only', 'origin', 'main');
  lines(hub, file, rows);
  commitAll(hub, msg);
  sh(hub, 'push', '-q', 'origin', 'main');
};

describe('delete check: work that reached main is not "pushed nowhere" (BLG-1315)', () => {
  it('squash-merged under another branch name, that branch deleted, and main later removed part of it', async () => {
    const ws = await mgr.createWorktree(project().id, 'hobby-ingest');
    lines(ws.path, 'admission.ts', ['export const one = 1;', 'export const two = 2;', 'export const three = 3;']);
    lines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    commitAll(ws.path, 'hobby ingest admission');
    // Pushed under another name, merged as a squash, and GitHub deleted that branch.
    sh(ws.path, 'push', '-q', 'origin', 'HEAD:feat/rat-2277-hobby-ingest-admission');
    squashOnHub('feat/rat-2277-hobby-ingest-admission');
    // A later commit on main takes out part of what the squash added.
    laterOnHub('admission.ts', ['export const one = 1;', 'export const three = 3;'], 'drop two');
    sh(repo, 'fetch', '-q', '--prune', 'origin');
    expect(await unpushedCommits(repo, 'beluga/hobby-ingest', 'origin/main')).toEqual({ count: 0, subjects: [] });
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
  });

  it('squash-merged while behind main, then main edited the same lines again', async () => {
    const ws = await mgr.createWorktree(project().id, 'behind');
    lines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    commitAll(ws.path, 'bottom');
    // Main moved on before the merge: the squash commit's tree is not the branch's.
    laterOnHub('other.md', ['other work'], 'other PR');
    sh(ws.path, 'push', '-q', 'origin', 'HEAD:feat/behind');
    squashOnHub('feat/behind');
    laterOnHub('notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom, rewritten on main'], 'rewrite bottom');
    sh(repo, 'fetch', '-q', '--prune', 'origin');
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
  });

  it('rebase-merged (new commits on main), then main rewrote one of its files', async () => {
    const ws = await mgr.createWorktree(project().id, 'rebased');
    lines(ws.path, 'one.md', ['one']);
    commitAll(ws.path, 'one');
    lines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    commitAll(ws.path, 'two');
    laterOnHub('other.md', ['other work'], 'other PR');
    // Rebase and merge on GitHub: the same changes, new commits, the branch deleted.
    sh(ws.path, 'push', '-q', 'origin', 'HEAD:feat/rebased');
    sh(hub, 'fetch', '-q', 'origin');
    sh(hub, 'checkout', '-q', '-B', 'rebasing', 'origin/feat/rebased');
    sh(hub, 'rebase', '-q', 'main');
    sh(hub, 'checkout', '-q', 'main');
    sh(hub, 'merge', '-q', '--ff-only', 'rebasing');
    sh(hub, 'push', '-q', 'origin', 'main', ':feat/rebased');
    laterOnHub('notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom, rewritten on main'], 'rewrite bottom');
    sh(repo, 'fetch', '-q', '--prune', 'origin');
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
  });

  it('pushed under another name: the remote has it', async () => {
    const ws = await mgr.createWorktree(project().id, 'renamed');
    lines(ws.path, 'one.md', ['one']);
    commitAll(ws.path, 'one');
    sh(ws.path, 'push', '-q', 'origin', 'HEAD:feat/some-other-name');
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
  });

  it('a merged pull request whose head is the branch tip clears the warning', async () => {
    const ws = await mgr.createWorktree(project().id, 'pr-merged');
    lines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    commitAll(ws.path, 'bottom');
    const tip = tipOf(ws.path);
    // Pushed, its pull request merged on GitHub in a way git here can't see (say, edited while merging), branch deleted.
    sh(ws.path, 'push', '-q', 'origin', 'HEAD:feat/pr');
    sh(ws.path, 'push', '-q', 'origin', ':feat/pr');
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1 });
    const asked: string[] = [];
    mgr.mergedPrAtHead = async (_dir, sha) => {
      asked.push(sha);
      return sha === tip;
    };
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
    // Never asked for nothing: a branch git already clears doesn't reach gh.
    expect(asked.every((s) => s === tip)).toBe(true);
  });

  it('gh that hangs never holds up the dialog, and a "no" clears nothing', async () => {
    const ws = await mgr.createWorktree(project().id, 'gh-slow');
    lines(ws.path, 'only.md', ['only here']);
    commitAll(ws.path, 'only here');
    mgr.mergedPrAtHead = () => new Promise(() => undefined);
    mgr.prCheckMs = 200;
    const t = Date.now();
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1, subjects: ['only here'] });
    expect(Date.now() - t).toBeLessThan(5_000);
    mgr.mergedPrAtHead = async () => {
      throw new Error('gh: not logged in');
    };
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1 });
  });

  it('still warns when only part of the branch reached main', async () => {
    const ws = await mgr.createWorktree(project().id, 'partial');
    lines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    lines(ws.path, 'extra.md', ['only on the branch']);
    commitAll(ws.path, 'two files');
    // Main got the same notes.md by another way, never extra.md.
    laterOnHub('notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch'], 'same bottom');
    laterOnHub('notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom, rewritten'], 'rewrite');
    sh(repo, 'fetch', '-q', 'origin');
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1, subjects: ['two files'] });
  });

  it('still warns for a deleted file main never deleted', async () => {
    const ws = await mgr.createWorktree(project().id, 'deleted');
    rmSync(path.join(ws.path, 'notes.md'));
    commitAll(ws.path, 'drop notes');
    laterOnHub('notes.md', ['top', 'changed'], 'edit notes');
    sh(repo, 'fetch', '-q', 'origin');
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1 });
  });

  it('a fetch that fails says Beluga could not check, not "pushed nowhere"', async () => {
    const ws = await mgr.createWorktree(project().id, 'offline');
    lines(ws.path, 'only.md', ['only here']);
    commitAll(ws.path, 'only here');
    expect(await mgr.deletePlan(ws.id)).not.toHaveProperty('unchecked');
    sh(repo, 'remote', 'set-url', 'origin', path.join(base, 'gone.git'));
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1, unchecked: true });
    expect(await mgr.deleteLoss(ws.id)).toMatchObject({ unpushed: 1, unchecked: true });
  });
});

describe('mergedPrHeadIs: what GitHub says about a commit', () => {
  const sha = 'a'.repeat(40);
  it('a merged pull request with that head', () => {
    expect(mergedPrHeadIs(JSON.stringify([{ merged_at: '2026-12-14T10:00:00Z', head: { sha } }]), sha)).toBe(true);
  });
  it('open, closed unmerged, another head, or junk: no', () => {
    expect(mergedPrHeadIs(JSON.stringify([{ merged_at: null, head: { sha } }]), sha)).toBe(false);
    expect(mergedPrHeadIs(JSON.stringify([{ merged_at: '2026-12-14T10:00:00Z', head: { sha: 'b'.repeat(40) } }]), sha)).toBe(false);
    expect(mergedPrHeadIs('{"message":"Not Found"}', sha)).toBe(false);
    expect(mergedPrHeadIs('not json', sha)).toBe(false);
    expect(mergedPrHeadIs('[null, 3]', sha)).toBe(false);
  });
});

describe('lossWords: a commit Beluga could not check is not "pushed nowhere"', () => {
  it('says which', () => {
    expect(lossWords({ files: 2, unpushed: 1 })).toBe('2 uncommitted files, 1 commit pushed nowhere');
    expect(lossWords({ files: 0, unpushed: 2, unchecked: true })).toBe('2 commits Beluga could not check (remote not reached)');
  });
});
