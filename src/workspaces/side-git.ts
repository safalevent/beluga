import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';

/**
 * Git kept outside a project's folder ("side git"): a Plastic workspace is added with nothing
 * written into it, no `.git`, no `.gitignore`, no ignore.conf line. The git folder is Beluga's
 * (beside its worktrees, so instant copies stay on one drive), and git.ts gives every run in the
 * project's folder GIT_DIR and GIT_WORK_TREE. Its worktrees are ordinary: their `.git` file points
 * here. Every flow stays git: tasks, the Changes tab, merges, Check In, reviews.
 */

/** Long enough for git to read a big game project once (about 50 s for 4 GB measured, on a slow disk far more). */
export const FIRST_COMMIT_MS = 30 * 60_000;

/**
 * Plastic's ignore rules as git's (ignore.conf at the workspace's top). The common rules read the
 * same in both; a line starting with `^` is a Plastic regular expression git can't read, so it goes.
 */
export const gitIgnoresOf = (ignoreConf: string): string[] =>
  ignoreConf
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('^'));

/** What git leaves out of a side-git project: Plastic's folder, Beluga's, and what Plastic ignores (Library, Temp…). */
export function sideGitExcludes(root: string): string[] {
  const conf = path.join(root, 'ignore.conf');
  return ['.plastic/', '.beluga/', ...(existsSync(conf) ? gitIgnoresOf(readFileSync(conf, 'utf8')) : [])];
}

/** Git won't commit without a name and email: borrow this computer's user name when none is set. */
async function author(gitDir: string): Promise<string[]> {
  if ((await git(gitDir, ['config', 'user.email']).catch(() => '')).trim()) return [];
  const me = os.userInfo().username;
  return ['-c', `user.name=${me}`, '-c', `user.email=${me}@localhost`];
}

/**
 * Make the side git for `root` in `gitDir` and commit what the folder has, on `main`. Nothing in
 * `root` changes. When it fails, `gitDir` is taken away again.
 */
export async function setUpSideGit(root: string, gitDir: string): Promise<void> {
  if (existsSync(gitDir)) throw new Error(`${gitDir} is already there`);
  mkdirSync(path.dirname(gitDir), { recursive: true });
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: root };
  try {
    await git(path.dirname(gitDir), ['init', '--bare', '--quiet', '--initial-branch=main', gitDir]);
    // Not bare: it has a work tree, the project's folder (never core.worktree: linked worktrees would read it).
    await git(gitDir, ['config', 'core.bare', 'false']);
    // Game assets don't compress: storing them as they are halves the time of the first commit.
    await git(gitDir, ['config', 'core.compression', '0']);
    mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    writeFileSync(path.join(gitDir, 'info', 'exclude'), `${sideGitExcludes(root).join('\n')}\n`);
    await git(root, ['add', '-A'], FIRST_COMMIT_MS, env);
    await git(root, [...(await author(gitDir)), 'commit', '--quiet', '--allow-empty', '-m', `Start ${path.basename(root)}`], FIRST_COMMIT_MS, env);
  } catch (err) {
    rmSync(gitDir, { recursive: true, force: true });
    throw err;
  }
}
