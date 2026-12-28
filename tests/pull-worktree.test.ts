import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { screenOver } from './helpers.js';

/**
 * A pull request in a worktree (BLG-633), against real repositories: a bare origin with a
 * teammate's branch on it and a fork's pull ref (refs/pull/<n>/head, as GitHub keeps it), and the
 * project's main folder. Its own branch tracks origin's (a push updates it); a fork's gets pr-<n>.
 */

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

let base: string;
let repo: string;
let mate: string;
let store: Store;
let mgr: WorkspaceManager;
let ctl: WorkspaceController;

function mateCommits(branch: string, file: string, text: string): string {
  git(mate, 'switch', '-q', '-C', branch, 'origin/main');
  writeFileSync(path.join(mate, file), text);
  git(mate, 'add', '.');
  git(mate, 'commit', '-q', '-m', `${branch}: ${file}`);
  return git(mate, 'rev-parse', 'HEAD').trim();
}

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-pull-')));
  const origin = path.join(base, 'app.git');
  repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'app\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  mate = path.join(base, 'mate');
  execFileSync('git', ['clone', '-q', origin, mate]);
  mateCommits('fix/email', 'email.ts', 'decode\n');
  git(mate, 'push', '-q', 'origin', 'fix/email');
  mateCommits('their-fork-branch', 'fork.ts', 'from a fork\n');
  git(mate, 'push', '-q', 'origin', 'their-fork-branch:refs/pull/7/head');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  store = new Store(initialState('room'));
  mgr = new WorkspaceManager(wsStore);
  ctl = new WorkspaceController({ manager: mgr, store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: screenOver(store).intend, askClaude: () => undefined });
  await ctl.refresh();
});

const pid = () => mgr.list.find((p) => p.root)!.id;

describe('a pull request in a worktree', () => {

  it('opens the worktree already on its branch instead of making another, and a double click makes one', async () => {
    const pull = { number: 12, branch: 'fix/email', title: 'Decode emails' };
    const [a, b] = await Promise.all([ctl.openPull(pid(), pull.number, pull), ctl.openPull(pid(), pull.number, pull)]);
    expect(a!.id).toBe(b!.id);
    const again = await ctl.openPull(pid(), pull.number, pull);
    expect(again!.id).toBe(a!.id);
    expect(mgr.list.find((p) => p.root)!.workspaces.filter((w) => w.kind === 'worktree')).toHaveLength(1);
  });

  it('a fork’s commits are on GitHub, so deleting it loses none of them; yours on top it warns about (BLG-746)', async () => {
    const ws = await ctl.openPull(pid(), 7, { number: 7, branch: 'their-fork-branch', title: 'From a fork', fork: true });
    expect(await mgr.deletePlan(ws!.id)).toBeUndefined();
    await mgr.refresh();
    expect(mgr.find(ws!.id)?.status).toMatchObject({ ahead: 1 });
    expect(mgr.find(ws!.id)?.status?.unpushed).toBeUndefined();
    writeFileSync(path.join(ws!.path, 'mine.ts'), 'mine\n');
    git(ws!.path, 'add', '.');
    git(ws!.path, 'commit', '-q', '-m', 'mine');
    expect(await mgr.deletePlan(ws!.id)).toMatchObject({ unpushed: 1, subjects: ['mine'] });
    await mgr.remove(ws!.id);
    expect(git(repo, 'for-each-ref', 'refs/beluga/pulls').trim()).toBe('');
  });
});
