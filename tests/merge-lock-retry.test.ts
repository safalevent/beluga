import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitError, INDEX_BUSY, mergeInto } from '../src/workspaces/git.js';

/**
 * BLG-1323: a friend's merge failed with "could not write index": another git (Beluga's own look at
 * the folder, an agent's commit, an editor; on Windows an antivirus) had the index that moment. The
 * merge now waits and tries again, and when it stops and can't be undone, it says so.
 */

const run = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repo on main with a branch `feature` that adds a.txt. */
function repo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'merge-lock-'));
  dirs.push(dir);
  run(dir, 'init', '-q', '-b', 'main');
  run(dir, 'config', 'user.name', 'Test');
  run(dir, 'config', 'user.email', 'test@example.com');
  run(dir, 'config', 'core.hooksPath', '.git/hooks');
  writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', 'base');
  run(dir, 'checkout', '-qb', 'feature');
  writeFileSync(path.join(dir, 'a.txt'), 'from the branch\n');
  run(dir, 'add', '-A');
  run(dir, 'commit', '-qm', 'add a');
  run(dir, 'checkout', '-q', 'main');
  return dir;
}

/** Hold .git/index.lock as another git would, and let go of it after `ms`. */
function holdLock(dir: string, ms: number): void {
  const lock = path.join(dir, '.git', 'index.lock');
  writeFileSync(lock, '');
  setTimeout(() => existsSync(lock) && unlinkSync(lock), ms);
}

describe('the index held by another git', () => {
  it('is recognised in each of git’s words for it', () => {
    expect(INDEX_BUSY.test("fatal: Unable to create '/r/.git/index.lock': File exists.")).toBe(true);
    expect(INDEX_BUSY.test('error: could not write index')).toBe(true);
    expect(INDEX_BUSY.test('fatal: Unable to write new index file')).toBe(true);
    expect(INDEX_BUSY.test('CONFLICT (content): Merge conflict in a.txt')).toBe(false);
  });

  it('a squash merge waits for it and goes through', async () => {
    const dir = repo();
    holdLock(dir, 250);
    await expect(mergeInto(dir, 'feature', 'main', { squash: 'Add a' })).resolves.toEqual({ ok: true });
    expect(run(dir, 'log', '-1', '--format=%s').trim()).toBe('Add a');
    expect(run(dir, 'status', '--porcelain').trim()).toBe('');
  });

  it('a merge commit waits for it and goes through', async () => {
    const dir = repo();
    holdLock(dir, 250);
    await expect(mergeInto(dir, 'feature', 'main')).resolves.toEqual({ ok: true });
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(true);
  });
});

describe('a merge that stops', () => {
  it('is undone when it can be: the main folder is clean again', async () => {
    const dir = repo();
    const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    await expect(mergeInto(dir, 'feature', 'main', { squash: 'Add a' })).rejects.toThrow(/the hook says no/);
    expect(run(dir, 'status', '--porcelain', '--untracked-files=no').trim()).toBe('');
  });

  it('says so when its undo fails too, and how to clear it', async () => {
    const dir = repo();
    // The commit fails, and a.txt is changed again in the folder: reset --merge can't put it back.
    const hook = path.join(dir, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "edited meanwhile" >> a.txt\necho "the hook says no" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const err = await mergeInto(dir, 'feature', 'main', { squash: 'Add a' }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GitError);
    const message = (err as Error).message;
    expect(message).toMatch(/the hook says no/);
    expect(message).toMatch(/couldn't undo the merge/);
    expect(message).toContain(dir);
    expect(message).toMatch(/git reset --merge/);
  });
});
