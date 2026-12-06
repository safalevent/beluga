import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/** B2-36: a task started after local main moved (merged here, not pushed) starts at the new main, in every copy mode. */
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();

let base: string;
let root: string;
let mgr: WorkspaceManager;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'fresh-base-')));
  const origin = path.join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  root = path.join(base, 'code', 'app');
  git(base, 'clone', '-q', origin, root);
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 'T');
  git(root, 'checkout', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'a.txt'), 'one\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'one');
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'remote', 'set-head', 'origin', 'main');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const project = () => mgr.list.find((p) => p.root === root)!;
const moveMain = (): string => {
  writeFileSync(path.join(root, 'b.txt'), 'two\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'two (merged here, not pushed)');
  return git(root, 'rev-parse', 'main');
};

describe('a started task begins at the current local main', () => {
  it('starts at local main once it moved past origin, whatever the copy mode', async () => {
    expect(project().base).toBe('origin/main');
    const main = moveMain();
    for (const copy of ['full', 'lean', 'instant', 'cached'] as const) {
      const ws = await mgr.createWorktree(project().id, `task-${copy}`, undefined, { copy });
      expect(git(ws.path, 'rev-parse', 'HEAD'), copy).toBe(main);
      expect(ws.base).toBe('main');
    }
    const turn = await mgr.createTurnTask(project().id, 'turn-task');
    expect(git(root, 'rev-parse', turn.turn!.branch)).toBe(main);
  });

  it('keeps origin/main when local main has nothing newer', async () => {
    const ws = await mgr.createWorktree(project().id, 'plain');
    expect(ws.base).toBe('origin/main');
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
  });
});
