import { appendFile, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { holdsSecrets, snapshotWork } from '../core/friend-share/fork.js';
import { MAX_DOWNLOAD_BYTES } from '../protocol.js';
import { MAX_HEADS, type SentAbout, isBranchName } from '../shared/bring.js';
import { git, gitInput } from '../workspaces/git.js';

/**
 * A project packed on the sender's computer to go to a factory: its branches and tags (just the branch
 * it is on, when the factory has the rest from origin) in one git bundle, as a friend's copy is (core/friend-share/copy.ts), with its changes not
 * committed as one more commit, as a fork's are (fork.ts snapshotWork: never a secret, nor what git
 * ignores). Everything is made in a git folder of its own that only reads the project's objects, so
 * nothing in the project changes: no ref, no index, no object, no config.
 */

const PACK_MS = 10 * 60_000;
/** Changes not committed, as the bundle carries them. */
export const WORK_REF = 'refs/beluga/not-committed';
/** The branch for a main folder that is on none. */
export const NO_BRANCH = 'beluga-no-branch';
/** The same changes make the same commit each time, so what is there already never goes again. */
const FIXED = { GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' };

export interface PackedLocal {
  /** None: the factory has it all. */
  readonly file?: string;
  readonly size: number;
  readonly about: SentAbout;
}

/** It's over the size that goes from one computer to another. */
export class TooBig extends Error {
  constructor(readonly size: number, max: number) {
    super(`it is ${mb(size)}, and at most ${mb(max)} goes from one computer to another`);
  }
}

/** A commit that isn't on origin has a file with secrets. */
export class SecretsInCommits extends Error {}

/** Commits can't be sent without a file of theirs: with a secret in one that origin lacks, none goes. */
async function refuseSecrets(root: string, tip: string): Promise<void> {
  const files = await git(root, ['-c', 'log.showSignature=false', 'log', '-c', '--no-renames', '--diff-filter=d', '--name-only', '-z', '--format=', tip, '--not', '--remotes=origin']);
  if (files.split('\0').some((f) => f.trim() && holdsSecrets(f.trim()))) throw new SecretsInCommits('a commit not pushed has a file that holds secrets');
}

export const mb = (bytes: number): string => (bytes < 100 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`);

/** Pack the project at `root` into `out` (a folder of its own), less the commits in `have`. `only`: the branch it's on and the changes not committed, nothing else. */
export async function packLocal(root: string, out: string, have: readonly string[], max = MAX_DOWNLOAD_BYTES, only?: 'branch'): Promise<PackedLocal> {
  const bare = path.join(out, 'pack.git');
  await mkdir(out, { recursive: true, mode: 0o700 });
  await git(out, ['init', '--quiet', '--bare', bare]);
  const objects = (await git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).trim();
  await mkdir(path.join(bare, 'objects', 'info'), { recursive: true });
  await appendFile(path.join(bare, 'objects', 'info', 'alternates'), `${objects.replace(/\\/g, '/')}\n`);

  const tip = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (only) await refuseSecrets(root, tip);
  const on = (await git(root, ['branch', '--show-current'])).trim();
  const branch = isBranchName(on) ? on : NO_BRANCH;
  const listed = only ? [] : (await git(root, ['for-each-ref', '--sort=-committerdate', `--count=${MAX_HEADS}`, '--format=%(objectname) %(refname)', 'refs/heads'])).split('\n').flatMap((l) => {
    const [sha = '', ref = ''] = l.split(' ');
    const name = ref.slice('refs/heads/'.length);
    return isBranchName(name) ? [{ name, sha }] : [];
  });
  const heads = [{ name: branch, sha: tip }, ...listed.filter((h) => h.name !== branch)].slice(0, MAX_HEADS);
  const tags = only ? [] : (await git(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags'])).split('\n').filter(Boolean);
  const work = await snapshotWork(root, tip, { ...FIXED, GIT_OBJECT_DIRECTORY: path.join(bare, 'objects') });
  await gitInput(bare, ['update-ref', '--stdin'], [...heads.map((h) => `create refs/heads/${h.name} ${h.sha}`), ...tags.map((t) => t.split(' ')).map(([sha, ref]) => `create ${ref} ${sha}`), ...(work.sha ? [`create ${WORK_REF} ${work.sha}`] : [])].join('\n') + '\n');

  // Only commits this project has can be left out.
  const known: string[] = [];
  for (const h of have) if (await git(bare, ['cat-file', '-e', `${h}^{commit}`]).then(() => true, () => false)) known.push(`^${h}`);
  const file = path.join(out, 'project.bundle');
  const bundle = async (): Promise<number> => {
    if (known.length && !Number((await git(bare, ['rev-list', '--count', '--all', ...known])).trim())) return 0;
    await git(bare, ['bundle', 'create', '--quiet', file, '--all', ...known], PACK_MS);
    return (await stat(file)).size;
  };
  const about = { branch, tip, heads, changed: work.changed, secrets: work.secrets };
  let size = await bundle();
  let left = false;
  if (size > max && work.sha) {
    // Too big with the changes not committed: the commits alone may still go.
    await git(bare, ['update-ref', '-d', WORK_REF]);
    left = true;
    size = await bundle();
  }
  if (size > max) {
    await rm(file, { force: true });
    throw new TooBig(size, max);
  }
  return { ...(size ? { file } : {}), size, about: { ...about, ...(work.sha && !left ? { work: work.sha } : {}), ...(left ? { workLeft: true as const } : {}) } };
}
