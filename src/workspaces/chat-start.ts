import { git, gitInput, tryGit } from './git.js';

/**
 * Where a conversation's next worktree of a project starts when that isn't the project's base: a
 * member's own version of it (machines/bring-local.ts), as a commit (`tip`) and, on top of it, one
 * commit of their changes not committed (`work`). Kept as refs in the project's repository, so it
 * outlives a restart and git keeps the commits; the worktree that starts from it uses it up.
 */

const STARTS = 'refs/beluga/start';
const isId = (id: string): boolean => /^[\w-]{1,100}$/.test(id);

export interface ChatStart {
  readonly tip: string;
  readonly work?: string;
}

const refAt = async (root: string, ref: string): Promise<string | undefined> => (await tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))?.trim() || undefined;

export async function startOf(root: string, chat: string): Promise<ChatStart | undefined> {
  if (!isId(chat)) return undefined;
  const [tip, work] = await Promise.all([refAt(root, `${STARTS}/${chat}/tip`), refAt(root, `${STARTS}/${chat}/work`)]);
  return tip ? { tip, ...(work ? { work } : {}) } : undefined;
}

export async function dropStart(root: string, chat: string): Promise<void> {
  if (!isId(chat)) return;
  for (const part of ['tip', 'work']) await tryGit(root, ['update-ref', '-d', `${STARTS}/${chat}/${part}`]);
}

/** `chat`'s next worktree here starts there. Starts of conversations that are gone (`alive` says) go. */
export async function keepStart(root: string, chat: string, start: ChatStart, alive: (id: string) => boolean): Promise<void> {
  if (!isId(chat)) throw new Error('That conversation can’t have a worktree');
  const old = (await git(root, ['for-each-ref', '--format=%(refname)', STARTS])).split('\n').filter((ref) => {
    const id = ref.slice(STARTS.length + 1).split('/')[0]!;
    return ref && id !== chat && !alive(id);
  });
  await dropStart(root, chat);
  await gitInput(root, ['update-ref', '--stdin'], [`update ${STARTS}/${chat}/tip ${start.tip}`, ...(start.work ? [`update ${STARTS}/${chat}/work ${start.work}`] : []), ...old.map((ref) => `delete ${ref}`)].join('\n') + '\n');
}

/** The changes in commit `work` into the clean folder `dir`, which is on its parent: there, and not committed. */
export async function layWork(dir: string, work: string): Promise<void> {
  await git(dir, ['read-tree', '-m', '-u', 'HEAD', work]);
  await git(dir, ['reset', '--quiet']);
}

/**
 * Put a worktree that has nothing of its own yet at `start`: no change, no commit that `base` lacks,
 * and never pushed. → whether it moved; one with work in it stays exactly as it is.
 */
export async function moveUntouched(dir: string, base: string, start: ChatStart): Promise<boolean> {
  const branch = (await tryGit(dir, ['branch', '--show-current']))?.trim();
  if (!branch || (await refAt(dir, `refs/remotes/origin/${branch}`))) return false;
  if ((await tryGit(dir, ['status', '--porcelain'])) !== '') return false;
  if ((await tryGit(dir, ['rev-list', '--count', 'HEAD', '--not', base]))?.trim() !== '0') return false;
  // --keep: git itself refuses when a file it would change was changed meanwhile.
  if ((await tryGit(dir, ['reset', '--quiet', '--keep', start.tip])) === undefined) return false;
  if (start.work) await layWork(dir, start.work);
  return true;
}
