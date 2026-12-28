import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unpushedCommits } from '../src/workspaces/git.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { deletesSettled } from '../src/workspaces/others.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();
const commitIn = (dir: string, file: string, msg: string) => {
  writeFileSync(path.join(dir, file), `${msg}\n`);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', msg);
};
const writeLines = (dir: string, file: string, lines: readonly string[]) => writeFileSync(path.join(dir, file), `${lines.join('\n')}\n`);

let base: string;
let repo: string;
let mgr: WorkspaceManager;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-unpushed-')));
  const origin = path.join(base, 'app.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'pipe' });
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  sh(repo, 'init', '-b', 'main');
  commitIn(repo, 'README.md', 'init');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-u', 'origin', 'main');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

// Archiving deletes the folder it set aside in the background: let that finish first, or the two deletes race.
afterEach(async () => {
  await deletesSettled();
  rmSync(base, { recursive: true, force: true });
});

const project = () => mgr.list.find((p) => p.root)!;

/** Squash-merge a branch into main and push main, as GitHub's Squash and Merge does; the branch itself is never pushed. */
const squashIntoMain = (branch: string) => {
  sh(repo, 'merge', '--squash', branch);
  sh(repo, 'commit', '-m', `squash ${branch}`);
  sh(repo, 'push', 'origin', 'main');
};

describe('deleting a worktree with commits pushed nowhere (BLG-617)', () => {
  it('counts the commits only its branch has, and none once they are pushed', async () => {
    const ws = await mgr.createWorktree(project().id, 'readme');
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();

    commitIn(ws.path, 'a.txt', 'scene GIFs');
    commitIn(ws.path, 'b.txt', 'shorter README');
    expect(await mgr.deletePlan(ws.id)).toEqual({ branch: 'beluga/readme', into: 'origin/main', unpushed: 2, subjects: ['shorter README', 'scene GIFs'] });
    await mgr.refresh();
    expect(mgr.find(ws.id)?.status).toMatchObject({ ahead: 2, unpushed: 2 });

    // Pushed: the remote has them, so deleting the branch loses nothing.
    sh(ws.path, 'push', '-u', 'origin', 'beluga/readme');
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
    commitIn(ws.path, 'c.txt', 'after the push');
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1, subjects: ['after the push'] });
    await mgr.refresh();
    expect(mgr.find(ws.id)?.status).toMatchObject({ ahead: 3, unpushed: 1 });
  });

  it('a real change main never got still warns, though main changed the same file', async () => {
    commitIn(repo, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom'].join('\n'));
    sh(repo, 'push', 'origin', 'main');
    const ws = await mgr.createWorktree(project().id, 'not-merged');
    writeLines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    sh(ws.path, 'commit', '-am', 'bottom');
    writeLines(repo, 'notes.md', ['top from main', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom']);
    sh(repo, 'commit', '-am', 'other PR');
    sh(repo, 'push', 'origin', 'main');
    expect(await mgr.deletePlan(ws.id)).toMatchObject({ unpushed: 1, subjects: ['bottom'] });
  });

  // The old git is a shell script put first on PATH: Windows finds git.exe instead.
  it.skipIf(process.platform === 'win32')('with a git older than merge-tree --write-tree, the file history still finds it landed (BLG-1315)', async () => {
    commitIn(repo, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom'].join('\n'));
    sh(repo, 'push', 'origin', 'main');
    const ws = await mgr.createWorktree(project().id, 'old-git');
    writeLines(ws.path, 'notes.md', ['top', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    sh(ws.path, 'commit', '-am', 'bottom');
    squashIntoMain('beluga/old-git');
    writeLines(repo, 'notes.md', ['top from main', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'bottom from the branch']);
    sh(repo, 'commit', '-am', 'later PR');
    sh(repo, 'push', 'origin', 'main');
    // A git that has no `merge-tree --write-tree` (before 2.38): it says so and exits 129.
    const bin = path.join(base, 'old-git-bin');
    mkdirSync(bin);
    const real = execFileSync('which', ['git']).toString().trim();
    writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = "--write-tree" ] && { echo "error: unknown option \\\`write-tree'" >&2; exit 129; }; done\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    try {
      vi.resetModules();
      const old = await import('../src/workspaces/git.js');
      expect(await old.contentIn(repo, 'beluga/old-git', 'origin/main')).toBeUndefined();
      expect(await old.unpushedCommits(repo, 'beluga/old-git', 'origin/main')).toEqual({ count: 0, subjects: [] });
    } finally {
      process.env.PATH = PATH;
    }
  });

  it('none once it was squash-merged on the remote since the last fetch: it checks there before warning (BLG-746)', async () => {
    const ws = await mgr.createWorktree(project().id, 'merged-on-github');
    commitIn(ws.path, 'a.txt', 'one');
    commitIn(ws.path, 'b.txt', 'two');
    // Merged in the browser: the same change lands on origin's main, and nothing here has fetched it.
    const other = path.join(base, 'other');
    execFileSync('git', ['clone', '-q', path.join(base, 'app.git'), other], { stdio: 'pipe' });
    writeFileSync(path.join(other, 'a.txt'), 'one\n');
    writeFileSync(path.join(other, 'b.txt'), 'two\n');
    sh(other, 'add', '.');
    sh(other, 'commit', '-m', 'one and two (#1)');
    sh(other, 'push', 'origin', 'main');
    expect(await unpushedCommits(repo, 'beluga/merged-on-github', 'origin/main')).toMatchObject({ count: 2 });
    expect(await mgr.deletePlan(ws.id)).toBeUndefined();
  });

  it('a branch that is gone, or not a branch, has nothing to lose', async () => {
    expect(await unpushedCommits(repo, 'no-such-branch', 'main')).toEqual({ count: 0, subjects: [] });
    expect(await unpushedCommits(repo, '--all', 'main')).toEqual({ count: 0, subjects: [] });
  });
});
