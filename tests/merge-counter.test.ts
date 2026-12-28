import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { basesOf, loadSupportFile, mergedByGit } from '../src/core/merge-counter.js';
import { type SupportRecord, dueAsk, mergeKey } from '../src/core/support-store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** Merged work made in Beluga, counted once per branch, and the star and coffee asks it brings. */

const ROOT = '/code/app';

const worktree = (id: string, branch: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: ROOT, name: id, path: `/wt/${id}`, kind: 'worktree', branch, base: 'origin/main', createdAt: 1000, external: false, ...more });
const record = (merges: number, more: Partial<SupportRecord> = {}): SupportRecord => ({ counted: Array.from({ length: merges }, (_, i) => mergeKey(ROOT, `b${i}`)), ...more });

describe('MergeCounter', () => {
  it('loads an old support.json that still has a coffee answer, and drops it', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-support-')), 'support.json');
    const answered = { merges: 5, answer: 'later', times: 1, at: 1 };
    writeFileSync(file, JSON.stringify({ counted: record(5).counted, star: { ...answered, merges: 1, answer: 'yes' }, coffee: answered }));
    const loaded = loadSupportFile(file);
    expect(loaded).toEqual({ counted: record(5).counted, star: { ...answered, merges: 1, answer: 'yes' } });
    expect(dueAsk({ ...loaded, counted: record(10).counted })).toBeUndefined();
  });
});

describe('mergedByGit', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

  function repo(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-merged-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'start');
    return dir;
  }

  it('says merged for a branch whose own commits are in main (a merge or a fast-forward)', async () => {
    const dir = repo();
    git(dir, 'switch', '-q', '-c', 'feat/merged');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
    git(dir, 'switch', '-q', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'meanwhile');
    git(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'feat/merged');
    git(dir, 'switch', '-q', '-c', 'feat/ff');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'more');
    git(dir, 'switch', '-q', 'main');
    git(dir, 'merge', '-q', '--ff-only', 'feat/ff');
    expect(await mergedByGit(dir, 'feat/merged', ['main'])).toBe(true);
    expect(await mergedByGit(dir, 'feat/ff', ['origin/main', 'main'])).toBe(true);
  });

  it('says not merged for work not in main, a branch nobody committed on, and a branch that is gone', async () => {
    const dir = repo();
    git(dir, 'branch', 'feat/empty');
    git(dir, 'switch', '-q', '-c', 'feat/open');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
    git(dir, 'switch', '-q', 'main');
    // main moves on: the untouched branch is behind it, which isn't merged work.
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'later');
    expect(await mergedByGit(dir, 'feat/open', ['main'])).toBe(false);
    expect(await mergedByGit(dir, 'feat/empty', ['main'])).toBe(false);
    expect(await mergedByGit(dir, 'feat/nothing', ['main'])).toBe(false);
  });

  it('looks in origin’s default branch, the local one and where the worktree started', () => {
    const ws = worktree('w1', 'feat/a', { base: 'origin/main' });
    const project = { id: 'p1', name: 'app', root: ROOT, base: 'origin/main', workspaces: [], sync: { branch: 'main', upstream: 'origin/main', local: true, ahead: 0, behind: 0, onDefault: true } } as unknown as Project;
    expect(basesOf(ws, project)).toEqual(['origin/main', 'main']);
    expect(basesOf({ ...ws, base: 'HEAD' }, undefined)).toEqual([]);
  });
});
