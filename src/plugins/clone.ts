import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_DIR } from '../shared/scratch-dir.js';
import { CHECKOUT_TIMEOUT, git, tryGit } from '../workspaces/git.js';
import { fetchRemote, operationIn } from '../workspaces/sync.js';
import { MANIFEST_FILE, readManifest } from './manifest.js';

/**
 * A plugin's folder that is a Git clone, for its updates (updates.ts): what is new online, and the
 * folder moved from one commit to another. Fast-forward only, and never a folder with work of yours
 * in it: each move looks again first, and uses the git commands that refuse to write over a change.
 */

/** None of the folder's own hooks, and nothing of its submodules. */
const QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false'] as const;

/** A clone, or a worktree of one, at its top: a folder inside a bigger repository is that repository's to update. */
export const isClone = (dir: string): boolean => existsSync(path.join(dir, '.git'));

export type CloneState =
  /** Beluga leaves it alone, and why, in words for a person. */
  | { readonly left: string }
  /** `next`: the newer commit online. */
  | { readonly at: string; readonly next?: string };

const HAS_CHANGES = 'Its folder has changes of its own, so Beluga leaves it alone.';

interface Look {
  readonly at: string;
  readonly branch: string;
  /** The branch online it follows, and how many commits only this folder has. */
  readonly upstream?: string;
  readonly ahead: number;
  /** Uncommitted work in it, new files too (not an agent's own scratch folder), or a merge that isn't finished. */
  readonly changed: boolean;
}

/** Everything about the folder in one git run. Throws when git can't say. */
async function lookAt(dir: string): Promise<Look> {
  const [out, operation] = await Promise.all([
    git(dir, ['--no-optional-locks', ...QUIET, 'status', '--porcelain=v2', '--branch', '--ahead-behind', '--ignore-submodules=all', '--', '.', `:(exclude,top)${PROJECT_DIR}`]),
    operationIn(dir),
  ]);
  const says = (name: string): string | undefined => new RegExp(`^# branch\\.${name} (.+)$`, 'm').exec(out)?.[1]?.trim();
  const ahead = /^\+(\d+) /.exec(says('ab') ?? '')?.[1];
  const upstream = says('upstream');
  return { at: says('oid') ?? '', branch: says('head') ?? '', ...(upstream && ahead !== undefined ? { upstream } : {}), ahead: Number(ahead ?? 0), changed: operation !== undefined || out.split('\n').some((l) => l !== '' && !l.startsWith('# ')) };
}

/** Where it is, and what is newer on the branch it follows, as last fetched. */
export async function cloneState(dir: string): Promise<CloneState> {
  if (existsSync(path.join(dir, '.gitmodules'))) return { left: 'It is made of several Git repositories (submodules), which Beluga doesn’t update.' };
  const [now, next, remote] = await Promise.all([lookAt(dir), tryGit(dir, ['rev-parse', '--verify', '--quiet', '@{upstream}^{commit}']), remoteOf(dir)]);
  if (now.branch === '(detached)') return { left: 'Its folder is on no branch, so there is nothing to follow.' };
  if (!now.upstream || !next || !remote) return { left: 'Its branch follows none online, so there is nothing to follow.' };
  if (now.changed) return { left: HAS_CHANGES };
  if (now.ahead) return { left: 'Its folder has commits of its own, so Beluga leaves it alone.' };
  return next.trim() === now.at ? { at: now.at } : { at: now.at, next: next.trim() };
}

/** The remote its branch follows. Not another branch here ("."), nor a name git would read as an option. */
async function remoteOf(dir: string): Promise<string | undefined> {
  const branch = (await tryGit(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']))?.trim();
  const remote = branch ? (await tryGit(dir, ['config', `branch.${branch}.remote`]))?.trim() : undefined;
  return remote && /^\w[\w./-]*$/.test(remote) ? remote : undefined;
}

/** What a plain clone has in its own settings: none of it runs a command. */
const PLAIN = /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf|longpaths|quotepath)|remote\..+\.(url|pushurl|fetch|prune|tagopt|gh-resolved)|(branch|user|pull|push|color|advice)\..+|extensions\.objectformat)$/i;

/**
 * Whether git may run in the folder of a plugin that may run nothing itself: a folder someone sent
 * can name commands in its Git settings, or bring hooks, and git would run them as you.
 */
export async function plainClone(dir: string): Promise<boolean> {
  const common = (await tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim();
  const keys = await tryGit(dir, ['config', '--local', '--list', '--name-only']);
  if (!common || keys === undefined) return false;
  const hooks = path.join(common, 'hooks');
  if (existsSync(hooks) && readdirSync(hooks).some((f) => !f.endsWith('.sample'))) return false;
  return keys.split('\n').every((k) => !k.trim() || PLAIN.test(k.trim()));
}

/** Ask online what is new → why that failed, unless this computer is only offline. `signIn`: asking again soon is no use. */
export async function fetchClone(dir: string): Promise<{ readonly text: string; readonly signIn: boolean } | undefined> {
  const remote = await remoteOf(dir);
  if (!remote) return undefined;
  const r = await fetchRemote(dir, remote);
  return r.ok || r.reason === 'offline' ? undefined : { text: r.message, signIn: r.reason !== 'other' };
}

/** The manifest a commit has, before the folder has it. */
export async function manifestAt(dir: string, commit: string): Promise<ReturnType<typeof readManifest>> {
  const text = await tryGit(dir, ['cat-file', 'blob', `${commit}:${MANIFEST_FILE}`]);
  return text === undefined ? { ok: false, problems: [`It has no ${MANIFEST_FILE}.`] } : readManifest(text);
}

/** To the newer commit, if the folder is still as it was seen. */
export async function forward(dir: string, from: string, to: string): Promise<void> {
  const now = await cloneState(dir);
  if ('left' in now) throw new Error(now.left);
  if (now.at !== from) throw new Error('Its folder changed meanwhile.');
  await git(dir, [...QUIET, 'merge', '--ff-only', to], CHECKOUT_TIMEOUT);
}

/** Back to the commit before an update, if the folder is still as that update left it. `--keep`: never over a change of yours. */
export async function backward(dir: string, from: string, to: string): Promise<void> {
  const now = await lookAt(dir);
  if (now.at !== from) throw new Error('Its folder changed meanwhile.');
  if (now.changed) throw new Error(HAS_CHANGES);
  await git(dir, [...QUIET, 'reset', '--keep', to], CHECKOUT_TIMEOUT);
}
