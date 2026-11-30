import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';
import { addInstantWorktree } from '../src/workspaces/instant-worktree.js';

/**
 * B2-4: a Plastic project (a Plastic workspace that is also a local git repo, B2-2) on a Dev Drive.
 * Its instant copies never take Plastic's `.plastic` folder: the copy would be the main folder's
 * workspace again. Runs anywhere: off a Dev Drive the same copy is a full one.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
let base: string;
let root: string;
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-plastic-')));
  root = path.join(base, 'game');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 'T');
  // As B2-2's ignoreEachOther leaves it: git ignores Plastic's folder.
  write(root, '.gitignore', '.plastic/\nLibrary/\n');
  write(root, 'Assets/Player.cs', 'class Player {}\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'game');
  write(root, '.plastic/plastic.workspace', 'game\n00000000-0000-0000-0000-000000000000\n');
  write(root, 'Library/ArtifactDB', 'cache\n');
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('instant copies of a Plastic project', () => {
  it('can be made on a Dev Drive like a git project’s', async () => {
    expect(await canClone(root, path.join(base, 'workspaces'), 'win32', async () => true)).toEqual({ ok: true });
  });

  it('leave Plastic’s workspace behind, keep the caches, and land in main through git', async () => {
    const dir = path.join(base, 'workspaces', 'task');
    mkdirSync(path.dirname(dir), { recursive: true });
    const made = await addInstantWorktree({ repo: root, dir, add: ['-b', 'beluga/task', dir, 'main'], newBranch: 'beluga/task', source: root, exact: false });
    expect(made.made).toBe(true);
    expect(existsSync(path.join(dir, '.plastic'))).toBe(false);
    expect(readFileSync(path.join(dir, 'Library', 'ArtifactDB'), 'utf8')).toBe('cache\n');
    // The agent's change is the task branch's; merged, it's main's, which B2-2 checks in to Plastic.
    write(dir, 'Assets/Player.cs', 'class Player { jump() {} }\n');
    git(dir, 'commit', '-q', '-am', 'jump');
    git(root, 'merge', '-q', '--ff-only', 'beluga/task');
    expect(readFileSync(path.join(root, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player { jump() {} }\n');
    expect(existsSync(path.join(root, '.plastic', 'plastic.workspace'))).toBe(true);
  });

  it('leave it behind in an exact copy too', async () => {
    const dir = path.join(base, 'workspaces', 'fork');
    mkdirSync(path.dirname(dir), { recursive: true });
    const made = await addInstantWorktree({ repo: root, dir, add: ['-b', 'beluga/fork', dir, 'main'], newBranch: 'beluga/fork', source: root, exact: true });
    expect(made.made).toBe(true);
    expect(existsSync(path.join(dir, '.plastic'))).toBe(false);
    expect(existsSync(path.join(dir, 'Library', 'ArtifactDB'))).toBe(true);
  });
});
