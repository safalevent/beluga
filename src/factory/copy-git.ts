import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isSecretPath } from '../core/shares.js';
import { MAX_BUNDLE } from '../core/plans/move-git.js';
import { SCRATCH_DIR } from '../shared/scratch-dir.js';
import { git, hasRemote, tryGit } from '../workspaces/git.js';

/**
 * A worktree's files sent to run a command on, as git objects. Here: a snapshot commit of the
 * worktree as it is now, on top of its HEAD, made through a throwaway index (its branch, staging and
 * files are not touched), and a bundle with only what the other computer lacks. Nothing is pushed.
 * There: the copy's folder is brought to exactly that snapshot, its changes not committed again, and
 * what git ignores (node_modules, build caches) stays for the next run.
 */

const GIT_MS = 120_000;
const COMMITS_TOLD = 100;
const TIPS_TOLD = 50;
const SENDING = 'refs/beluga/sending';
const HELD = 'refs/beluga/run';
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** The same files on the same commit are the same snapshot, so nothing is sent for them. */
const AS_BELUGA = { GIT_AUTHOR_NAME: 'Beluga', GIT_AUTHOR_EMAIL: 'beluga@localhost', GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_NAME: 'Beluga', GIT_COMMITTER_EMAIL: 'beluga@localhost', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' };

export interface Snapshot {
  /** The snapshot commit; its parent is the worktree's HEAD. */
  readonly snap: string;
  /** Changed files left out: secrets never travel. */
  readonly secretsLeft: number;
}

const lines = (out: string): string[] => out.split('\n').map((l) => l.trim()).filter(Boolean);
const list0 = (out: string): string[] => out.split('\0').filter(Boolean);
const inTemp = async <T>(work: (dir: string) => Promise<T>): Promise<T> => {
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-run-'));
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** The worktree's own index copied (git then reads only files that changed), else one made from HEAD. */
async function copyIndex(dir: string, to: string, env: Record<string, string>): Promise<void> {
  const own = path.resolve(dir, (await git(dir, ['rev-parse', '--git-path', 'index'])).trim());
  if (!existsSync(own)) return void (await git(dir, ['read-tree', 'HEAD'], GIT_MS, env));
  copyFileSync(own, to);
  // Not newer than the one it copies: git trusts a file's time only against its index's.
  const at = Math.floor(statSync(own).mtimeMs / 1000);
  utimesSync(to, at, at);
}

/** The worktree as it is now, as a commit nothing points at. */
export async function takeSnapshot(dir: string): Promise<Snapshot> {
  return inTemp(async (tmp) => {
    const index = path.join(tmp, 'index');
    const env = { GIT_INDEX_FILE: index };
    await copyIndex(dir, index, env);
    await git(dir, ['add', '-A'], GIT_MS, env);
    const changed = list0(await git(dir, ['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD'], GIT_MS, env));
    const secrets = changed.filter((p) => isSecretPath(p));
    const out = [...secrets, ...changed.filter((p) => p.startsWith(`${SCRATCH_DIR}/`))];
    if (out.length) {
      const names = path.join(tmp, 'left-out');
      writeFileSync(names, out.join('\0'), { mode: 0o600 });
      await git(dir, ['reset', '-q', `--pathspec-from-file=${names}`, '--pathspec-file-nul', 'HEAD'], GIT_MS, { ...env, GIT_LITERAL_PATHSPECS: '1' });
    }
    const tree = (await git(dir, ['write-tree'], GIT_MS, env)).trim();
    const snap = (await git(dir, ['commit-tree', tree, '-p', 'HEAD', '-m', 'A copy to run a command on'], GIT_MS, AS_BELUGA)).trim();
    return { snap, secretsLeft: secrets.length };
  });
}

/** Commits the other computer may have: this branch's newest, and what origin has. */
export async function commitsToAsk(dir: string): Promise<string[]> {
  const own = lines(await git(dir, ['rev-list', `--max-count=${COMMITS_TOLD}`, 'HEAD'], GIT_MS));
  const tips = lines((await tryGit(dir, ['for-each-ref', `--count=${TIPS_TOLD}`, '--sort=-committerdate', '--format=%(objectname)', 'refs/remotes/origin'])) ?? '');
  const forks = lines((await tryGit(dir, ['merge-base', 'HEAD', 'refs/remotes/origin/HEAD'])) ?? '');
  return [...new Set([...forks, ...own, ...tips])].filter((c) => SHA.test(c));
}

export interface SentSnapshot {
  /** The snapshot's name in the bundle. */
  readonly ref: string;
  readonly bundle: string;
}

/**
 * The snapshot as a bundle without what is there already: the commits in `have`, and the files of
 * `at`, the snapshot its copy is at. Git leaves out the files of a commit only when what it sends
 * builds on it, so both snapshots go under one commit that is there for nothing else.
 */
export async function bundleSnapshot(dir: string, snap: string, have: readonly string[], at?: string): Promise<SentSnapshot> {
  const ref = `${SENDING}/${randomUUID()}`;
  const known: string[] = [];
  for (const c of [...have, ...(at ? [at] : [])]) if (SHA.test(c) && (await tryGit(dir, ['cat-file', '-e', `${c}^{commit}`])) !== undefined) known.push(`^${c}`);
  return inTemp(async (tmp) => {
    const file = path.join(tmp, 'run.bundle');
    const joined = at && known.includes(`^${at}`) ? (await git(dir, ['commit-tree', `${snap}^{tree}`, '-p', snap, '-p', at, '-m', 'Sent'], GIT_MS, AS_BELUGA)).trim() : snap;
    await git(dir, ['update-ref', ref, joined]);
    try {
      await git(dir, ['bundle', 'create', '-q', file, ref, ...known], GIT_MS);
    } finally {
      await tryGit(dir, ['update-ref', '-d', ref]);
    }
    const size = statSync(file).size;
    if (size > MAX_BUNDLE) throw new Error(`What that computer lacks of this project is too big to send over the link (${Math.round(size / 1024 / 1024)} MB, up to ${MAX_BUNDLE / 1024 / 1024} MB). Beluga pushed nothing. Push this branch to its origin yourself, then run it again`);
    return { ref, bundle: readFileSync(file).toString('base64') };
  });
}

/** Of `asked`, the commits this clone has with all that is under them (a branch or a held copy reaches them). */
async function reachable(root: string, asked: readonly string[]): Promise<string[]> {
  if (!asked.length) return [];
  const present = lines((await tryGit(root, ['rev-list', '--no-walk', '--ignore-missing', ...asked])) ?? '');
  if (!present.length) return [];
  const loose = new Set(lines((await tryGit(root, ['rev-list', '--ignore-missing', ...present, '--not', '--all'])) ?? present.join('\n')));
  return present.filter((c) => !loose.has(c));
}

/** What this clone has of `asked`; it looks at origin once when it has none of the newest. */
export async function commitsHere(root: string, asked: readonly string[]): Promise<string[]> {
  const safe = asked.filter((c) => SHA.test(c));
  const have = await reachable(root, safe);
  // The first is where the branch left origin's main: with it, only the branch's own work is missing.
  if ((safe[0] && have.includes(safe[0])) || !(await hasRemote(root))) return have;
  await tryGit(root, ['fetch', '--quiet', 'origin']);
  return reachable(root, safe);
}

const heldAs = (key: string, snap: string): string => `${HELD}/${key}/${snap}`;
export const holds = async (root: string, key: string, snap: string): Promise<boolean> => (await tryGit(root, ['rev-parse', '--verify', '--quiet', heldAs(key, snap)])) !== undefined;

/** A sent snapshot taken into this clone and held for its copy. */
export async function holdSnapshot(root: string, key: string, snap: string, sent: SentSnapshot): Promise<void> {
  if (!SHA.test(snap) || !new RegExp(`^${SENDING}/[0-9a-f-]{36}$`).test(sent.ref)) throw new Error('What came over isn’t a snapshot this Beluga can read');
  const came = `${HELD}/${key}/came-${randomUUID()}`;
  await inTemp(async (tmp) => {
    const file = path.join(tmp, 'run.bundle');
    writeFileSync(file, Buffer.from(sent.bundle, 'base64'), { mode: 0o600 });
    await git(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', file, `+${sent.ref}:${came}`], GIT_MS);
  });
  try {
    if ((await tryGit(root, ['merge-base', '--is-ancestor', snap, came])) === undefined) throw new Error('What came over isn’t the snapshot it said');
    await git(root, ['update-ref', heldAs(key, snap), snap]);
  } finally {
    await tryGit(root, ['update-ref', '-d', came]);
  }
}

/** Let go of a copy's held snapshots, all but `keep`. */
export async function dropHeld(root: string, key: string, keep?: string): Promise<void> {
  const refs = lines((await tryGit(root, ['for-each-ref', '--format=%(refname)', `${HELD}/${key}`])) ?? '');
  for (const ref of refs) if (!keep || ref !== heldAs(key, keep)) await tryGit(root, ['update-ref', '-d', ref]);
}

/** A path as a pattern that names only it, for git clean. */
const onlyThis = (rel: string): string => `/${rel.replace(/[\\*?[\]!# ]/g, '\\$&')}`;

/**
 * The copy's folder, exactly as `snap`: on its own branch at the snapshot's parent, with the rest as
 * changes not committed. Whatever a command there changed, added, committed or checked out is undone.
 * What git ignores stays, and so does a secret file of this computer's own (the project's .env).
 */
export async function bringTo(dir: string, branch: string, snap: string): Promise<void> {
  // A command stopped halfway through git leaves its lock; nothing else works in this folder.
  rmSync(path.resolve(dir, (await git(dir, ['rev-parse', '--git-path', 'index.lock'])).trim()), { force: true });
  await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await git(dir, ['reset', '-q', '--hard', snap], GIT_MS);
  const extra = list0(await git(dir, ['ls-files', '--others', '--exclude-standard', '-z'], GIT_MS));
  const secrets = extra.filter((p) => isSecretPath(p)).map(onlyThis);
  await git(dir, ['clean', '-ffdq', ...['/.beluga', ...secrets].flatMap((p) => ['-e', p])], GIT_MS);
  await git(dir, ['reset', '-q', '--mixed', `${snap}^`], GIT_MS);
}
