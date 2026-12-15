import { existsSync } from 'node:fs';
import path from 'node:path';
import { planArchive } from '../workspaces/archive.js';
import { tryGit } from '../workspaces/git.js';
import { inUse } from '../workspaces/leftovers.js';
import { removeWorktreeKeepingBranch } from '../workspaces/others.js';
import type { Workspace } from '../workspaces/types.js';

/**
 * The worktrees an agent made by hand (`git worktree add`) for a chat (in its own folder, or anywhere
 * its agent made one: BLG-1377) go with the chat, by the rule of its sub-agents' worktrees
 * (agent-worktree-cleanup.ts): the branch always stays, and one with uncommitted changes, with
 * something at work in it, or with no branch and commits of its own is kept. One with no branch
 * whose only own commits are merges (a milestone check combining the tasks' branches) goes: the
 * branches make them again. So is one
 * with ignored files of yours (.env, results): by the rule of an archive, which keeps them, while
 * here there is no archive to keep them in. All of it is read from the folder as it is now.
 */

export interface ChatCleanup {
  readonly removed: number;
  /** The names of those kept. */
  readonly kept: readonly string[];
}

/** `busy`: an agent works in it now. `lane`: runs the git step in the repository's turn. */
export async function removeChatWorktrees(list: readonly Workspace[], busy: (w: Workspace) => boolean, lane: <T>(repo: string, job: () => Promise<T>) => Promise<T>): Promise<ChatCleanup> {
  const kept: Workspace[] = [];
  let removed = 0;
  // Inner ones first: removing the outer folder would take one that is kept along.
  for (const w of [...list].sort((a, b) => b.path.length - a.path.length)) {
    const holdsKept = kept.some((k) => k.path.startsWith(w.path + path.sep));
    if (holdsKept || busy(w) || !(await nothingLost(w.path)) || (await holdsYours(w.path)) || (await inUse(w.path)) || !(await lane(w.projectRoot, () => gone(w)))) kept.push(w);
    else removed++;
  }
  return { removed, kept: kept.map((w) => w.name) };
}

/**
 * Removing it loses no commit: it is on a branch (the branch stays), or its HEAD has no commit
 * beyond the branches but merges of them. The folder itself says: a list can be older than the
 * last checkout. A folder that is gone has nothing to lose.
 */
const nothingLost = async (dir: string): Promise<boolean> => {
  if (!existsSync(dir) || (await tryGit(dir, ['symbolic-ref', '--quiet', 'HEAD']))) return true;
  const own = await tryGit(dir, ['rev-list', '--no-merges', 'HEAD', '--not', '--branches', '--remotes', '--tags']);
  return own !== undefined && own.trim() === '';
};

/** Ignored files that nothing makes again. One that cannot be read counts as held. */
export const holdsYours = async (dir: string): Promise<boolean> => existsSync(dir) && (await planArchive(dir, { archiving: true }).then((p) => p.keep.length > 0, () => true));

/** What to tell you afterwards (nothing when there were none). */
export function chatCleanupText(c: ChatCleanup): string | undefined {
  const n = (k: number): string => `${k} worktree${k === 1 ? '' : 's'}`;
  const removed = c.removed ? `Removed ${n(c.removed)} its agent made (branches kept).` : '';
  const kept = c.kept.length ? `Kept ${n(c.kept.length)} its agent made (${c.kept.join(', ')}): uncommitted changes, ignored files of yours (like .env), something at work there, or commits on no branch.` : '';
  return [removed, kept].filter(Boolean).join(' ') || undefined;
}

const gone = (w: Workspace): Promise<boolean> =>
  removeWorktreeKeepingBranch(w.projectRoot, w.path, false).then(
    () => true,
    () => false,
  );
