import type { ThreadWork } from '../shared/threads.js';
import { conflictedFiles, git, tryGit } from './git.js';

/**
 * A worktree thread's work goes back to its parent when its result does (BLG-1614). Before, the
 * commits stayed on the thread's own branch and the parent read only a summary, so work looked done
 * and never reached the parent's branch, or main. Now: a parent worktree in the same project gets
 * them merged into its branch; anything else is told, in facts, that the work is not shipped yet.
 * Uncommitted files are only counted: Beluga never commits for an agent (they may be left out on purpose).
 */

export interface CarrySide {
  readonly path: string;
  readonly projectRoot: string;
  readonly projectName: string;
  readonly branch?: string;
}

export interface CarryInput {
  readonly child: CarrySide & { readonly name: string };
  /** The parent's worktree; unset when the parent is not one (the main folder, Your Mac). */
  readonly parent?: CarrySide;
  /** The project's base the child's work ships to ("origin/main"), for work that can't come back. */
  readonly base: string;
  /** The parent's turn runs now: its folder is not touched. */
  readonly busy: () => boolean;
  /** Why its work must not merge (its turn failed or was stopped): half-done work stays on its branch. */
  readonly hold?: string;
}

/** What came of the child's work; undefined when it has no branch of its own (nothing to bring). */
export async function carryThreadWork(input: CarryInput): Promise<ThreadWork | undefined> {
  const { child, parent } = input;
  if (!child.branch) return undefined;
  const uncommitted = ((await tryGit(child.path, ['--no-optional-locks', 'status', '--porcelain'])) ?? '').split('\n').filter(Boolean).length;
  const pushed = (await count(child.projectRoot, [child.branch, '--not', '--remotes'])) === 0;
  const fact = { branch: child.branch, project: child.projectName, uncommitted, pushed };
  if (!parent?.branch || parent.projectRoot !== child.projectRoot || parent.branch === child.branch) {
    return { ...fact, commits: await count(child.projectRoot, [`${input.base}..${child.branch}`]), back: { kind: 'apart' } };
  }
  const into = parent.branch;
  const commits = await count(child.projectRoot, [`${into}..${child.branch}`]);
  if (commits === 0) return { ...fact, commits, back: { kind: 'merged', into } };
  if (input.hold) return { ...fact, commits, back: { kind: 'refused', into, why: input.hold } };
  if (input.busy()) return { ...fact, commits, back: { kind: 'refused', into, why: 'your chat was running a turn, so Beluga did not touch its folder' } };
  try {
    await git(parent.path, ['merge', '--no-ff', '--no-edit', '-m', `Merge thread ${child.name} (${child.branch})`, child.branch], 120_000);
    return { ...fact, commits, back: { kind: 'merged', into } };
  } catch (err) {
    const files = await conflictedFiles(parent.path);
    if (files.length) {
      await tryGit(parent.path, ['merge', '--abort']);
      return { ...fact, commits, back: { kind: 'conflict', into, files } };
    }
    return { ...fact, commits, back: { kind: 'refused', into, why: firstLine(err) } };
  }
}

async function count(cwd: string, range: readonly string[]): Promise<number> {
  const out = await tryGit(cwd, ['rev-list', '--count', ...range]);
  return out === undefined ? 0 : Number(out.trim()) || 0;
}

function firstLine(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.split('\n').find((l) => l.trim())?.replace(/^(error|fatal): /, '').trim() || 'git refused the merge';
}
