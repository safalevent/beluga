import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conflictedFiles, git, tryGit } from '../src/workspaces/git.js';

// KLD-58: helpers PR #66 wrote twice, now one; these pin the behaviour each copy had.
describe('polish-round leftovers', () => {
  it('conflictedFiles: the files a merge left conflicted (one helper for merges, combines and stash applies)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'kld58-'));
    const commit = async (body: string, msg: string) => {
      writeFileSync(path.join(dir, 'a.txt'), body);
      await git(dir, ['add', '.']);
      await git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg]);
    };
    await git(dir, ['init', '-q', '-b', 'main']);
    await commit('base\n', 'base');
    expect(await conflictedFiles(dir)).toEqual([]);
    await git(dir, ['checkout', '-qb', 'other']);
    await commit('theirs\n', 'theirs');
    await git(dir, ['checkout', '-q', 'main']);
    await commit('ours\n', 'ours');
    // Its own identity: a CI runner has none, and git won't start a merge without one.
    expect(await tryGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '--no-edit', 'other'])).toBeUndefined();
    expect(await conflictedFiles(dir)).toEqual(['a.txt']);
  });
});
