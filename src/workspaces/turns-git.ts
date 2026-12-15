import { git, gitInput, tryGit } from './git.js';
import { snapshot, snapshotBase } from './snapshots.js';
import { operationIn } from './sync.js';

/**
 * Turns in the main folder (BLG-1068), the git of it: whoever holds a project's main folder (a
 * task, on its own branch, or you, on yours) gives it to the next by parking their uncommitted
 * work, switching branches, and bringing the next one's parked work back. Parked work is kept
 * under Beluga's own refs, exactly: every file git doesn't ignore as it was, and what was staged
 * as it was staged. What git ignores (dependencies, an engine's caches) is never touched, so a
 * switch only rewrites the files that differ between the two branches.
 */

const ROOT = 'refs/beluga/turns';
const safe = (part: string): string => part.replace(/[^\w-]/g, '').slice(0, 80) || 'x';
const LONG = 10 * 60_000;

/** Who holds (or waits for) the main folder: a task by its id, or you. */
export type TurnOwner = { readonly task: string } | { readonly you: true };

const key = (o: TurnOwner): string => ('you' in o ? 'yours' : safe(o.task));
const workRef = (o: TurnOwner): string => `${ROOT}/${key(o)}/work`;
const indexRef = (o: TurnOwner): string => `${ROOT}/${key(o)}/index`;
const branchRef = `${ROOT}/yours/branch`;

/** Why the main folder can't change hands now, in words; undefined when it can. */
export async function cantSwitch(root: string): Promise<string | undefined> {
  const op = await operationIn(root).catch(() => undefined);
  if (op) return `a ${op} is in progress in the main folder`;
  const unmerged = (await tryGit(root, ['ls-files', '-u']))?.trim();
  if (unmerged) return 'the main folder has conflicts to resolve';
  return undefined;
}

/** The main folder has work that isn't committed (git ignores nothing it ignores). */
const dirty = async (root: string): Promise<boolean> => Boolean((await git(root, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all'], LONG)).trim());

/**
 * Park the main folder's uncommitted work as `owner`'s, then leave it clean on its HEAD. Nothing
 * to park: nothing kept. You (`you`) also have the branch you were on remembered.
 */
export async function park(root: string, owner: TurnOwner): Promise<void> {
  if ('you' in owner) {
    const branch = (await tryGit(root, ['symbolic-ref', '-q', 'HEAD']))?.trim();
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
    // Where you were: your branch, or the commit when HEAD was detached (a ref to a ref's name can't be kept: a blob).
    const said = branch ?? head;
    const blob = (await gitInput(root, ['hash-object', '-w', '--stdin'], said)).trim();
    await git(root, ['update-ref', branchRef, blob]);
  }
  if (!(await dirty(root))) {
    await tryGit(root, ['update-ref', '-d', workRef(owner)]);
    await tryGit(root, ['update-ref', '-d', indexRef(owner)]);
    return;
  }
  // What's staged, as a tree; then everything, as a snapshot commit on HEAD (neither touches a file or the index).
  const staged = (await git(root, ['write-tree'], LONG)).trim();
  await git(root, ['update-ref', indexRef(owner), staged]);
  await snapshot(root, workRef(owner), `Beluga: ${'you' in owner ? 'your' : 'a task’s'} uncommitted work, parked for a turn`);
  // Clean: tracked files as HEAD has them, untracked ones gone (they're in the snapshot); ignored ones stay.
  await git(root, ['reset', '--hard', '--quiet'], LONG);
  await git(root, ['clean', '-fd', '--quiet'], LONG);
}

/** Put `owner`'s parked work back over the main folder (on the commit it was parked on), and forget it. */
export async function unpark(root: string, owner: TurnOwner): Promise<void> {
  const work = (await tryGit(root, ['rev-parse', '--verify', '--quiet', `${workRef(owner)}^{commit}`]))?.trim();
  if (work) {
    const staged = (await tryGit(root, ['rev-parse', '--verify', '--quiet', indexRef(owner)]))?.trim();
    // Its files as they were, then its index as it was (the snapshot's untracked files are untracked again).
    await git(root, ['read-tree', '-u', '--reset', work], LONG);
    await git(root, ['read-tree', staged || 'HEAD'], LONG);
  }
  await tryGit(root, ['update-ref', '-d', workRef(owner)]);
  await tryGit(root, ['update-ref', '-d', indexRef(owner)]);
}

/** Whether `owner` has work parked. */
export async function hasParked(root: string, owner: TurnOwner): Promise<boolean> {
  return Boolean((await tryGit(root, ['rev-parse', '--verify', '--quiet', workRef(owner)]))?.trim());
}

/** The branch (or commit) you were on when a task first took the main folder. */
export async function yourPlace(root: string): Promise<string | undefined> {
  const blob = (await tryGit(root, ['rev-parse', '--verify', '--quiet', branchRef]))?.trim();
  return blob ? (await tryGit(root, ['cat-file', 'blob', blob]))?.trim() || undefined : undefined;
}

/** Check out `place` (a branch's full ref name, or a commit) in the clean main folder. */
async function checkout(root: string, place: string): Promise<void> {
  if (place.startsWith('refs/heads/')) await git(root, ['switch', '--quiet', '--no-guess', place.slice('refs/heads/'.length)], LONG);
  else await git(root, ['switch', '--quiet', '--detach', place], LONG);
}

export interface Hand {
  /** Who holds it now. */
  readonly from: TurnOwner;
  /** Who gets it: a task on its branch (made from `base` when it isn't there yet), or you. */
  readonly to: TurnOwner;
  readonly branch?: string;
  readonly base?: string;
}

/**
 * Give the main folder from one owner to the next. Refused (with why, and nothing changed) when
 * it can't be: an operation in progress, conflicts. If a step fails after the main folder was
 * parked, it's put back as it was (the one who held it, their branch and their work) and the
 * error thrown.
 */
export async function hand(root: string, h: Hand): Promise<void> {
  const why = await cantSwitch(root);
  if (why) throw new Error(`The main folder can’t change hands: ${why}.`);
  const from = (await tryGit(root, ['symbolic-ref', '-q', 'HEAD']))?.trim() || (await git(root, ['rev-parse', 'HEAD'])).trim();
  await park(root, h.from);
  try {
    if ('you' in h.to) {
      await checkout(root, (await yourPlace(root)) ?? from);
    } else {
      if (!h.branch) throw new Error('A task takes its turn on its own branch');
      const exists = Boolean((await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${h.branch}`]))?.trim());
      if (exists) await checkout(root, `refs/heads/${h.branch}`);
      else await git(root, ['switch', '--quiet', '-c', h.branch, h.base ?? 'HEAD'], LONG);
    }
    // Parked on another commit than the one it's on now (it committed, or its branch moved): its work goes on the commit it was parked on.
    const work = (await tryGit(root, ['rev-parse', '--verify', '--quiet', `${workRef(h.to)}^{commit}`]))?.trim();
    if (work && (await snapshotBase(root, work)) !== (await git(root, ['rev-parse', 'HEAD'])).trim()) {
      throw new Error('its parked work was made on another commit than its branch is on now');
    }
    await unpark(root, h.to);
    if ('you' in h.to) await tryGit(root, ['update-ref', '-d', branchRef]);
  } catch (err) {
    // Back as it was: the one who held it, on their place, with their work.
    await git(root, ['reset', '--hard', '--quiet'], LONG).catch(() => undefined);
    await git(root, ['clean', '-fd', '--quiet'], LONG).catch(() => undefined);
    await checkout(root, from).catch(() => undefined);
    await unpark(root, h.from).catch(() => undefined);
    throw err;
  }
}

/** Forget what a task kept here (it was deleted or archived), and you, when nothing is left of turns. */
export async function forgetTurn(root: string, owner: TurnOwner): Promise<void> {
  await tryGit(root, ['update-ref', '-d', workRef(owner)]);
  await tryGit(root, ['update-ref', '-d', indexRef(owner)]);
  if ('you' in owner) await tryGit(root, ['update-ref', '-d', branchRef]);
}
