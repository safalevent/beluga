import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dropStart, keepStart } from '../workspaces/chat-start.js';
import { git } from '../workspaces/git.js';
import { type Sendable, dropRefs, has, plain, whole } from './bring-land.js';
import { WORK_REF } from './bring-pack.js';
import { type BringReceiver, removeDir } from './bring-receive.js';

/**
 * What origin lacks of a project this factory has or can clone: the sender's branch with its commits
 * not pushed, and their changes not committed, over the link from their computer. It becomes where
 * that conversation's next worktree starts (workspaces/chat-start.ts). No branch here moves, and the
 * project's main folder stays as it is: other members work from it.
 */

/** The most of origin's branches said to the sender's computer when it and this one share none it named. */
const MAX_HAVE = 500;

export interface LocalHere {
  /** The branch their main folder is on, and its last commit. */
  readonly branch: string;
  readonly tip: string;
  /** Commits of it that origin lacks. */
  readonly unpushed: number;
  /** Their changes not committed, as one commit on top of `tip`. */
  readonly work?: string;
  readonly changed: number;
  /** Changed files that hold secrets: they stayed. */
  readonly secrets: number;
  /** The changes not committed were too big to come. */
  readonly workLeft?: boolean;
}

export interface LocalDeps {
  readonly receiver: BringReceiver;
  /** origin's branches brought up to date here (it may fail: then more is sent). */
  readonly fetch: (root: string) => Promise<void>;
  /** Whether that conversation is still here. */
  readonly alive: (id: string) => boolean;
}

/** The commits the sender's computer can leave out: those of origin's it stands on. */
async function haveOf(root: string, on: readonly string[], fetch: LocalDeps['fetch']): Promise<string[]> {
  const here = async (): Promise<string[]> => {
    const found = await Promise.all(on.map(async (sha) => ((await has(root, sha)) ? sha : undefined)));
    return found.filter((s) => s !== undefined);
  };
  let have = await here();
  if (have.length < on.length || !on.length) {
    await fetch(root);
    have = await here();
  }
  if (have.length) return have;
  const tips = await git(root, ['for-each-ref', `--count=${MAX_HAVE}`, '--sort=-committerdate', '--format=%(objectname)', 'refs/remotes/origin']);
  return [...new Set(tips.split('\n').filter((s) => /^[0-9a-f]{40}$/.test(s)))];
}

/** Get it into the repository at `root` as where `chat` starts. Rejects with why it couldn't come: then `chat` starts at the project's base. */
export async function landLocal(p: Sendable, root: string, chat: string, deps: LocalDeps, say: (doing: string) => void, signal?: AbortSignal): Promise<LocalHere> {
  const stage = await mkdtemp(path.join(os.tmpdir(), 'beluga-local-'));
  const incoming = `refs/beluga/incoming-${p.offer.id}`;
  try {
    // Whatever an earlier message brought is no longer how it is there.
    await dropStart(root, chat);
    say(`Asking your computer for your work on ${p.name}`);
    const have = await haveOf(root, p.on ?? [], deps.fetch);
    const { about, file } = await deps.receiver.want(p.offer.id, stage, { have, only: 'branch', ...(signal ? { signal } : {}), onBytes: () => say(`Getting your work on ${p.name} from your computer`) });
    if (file) {
      // Either may not be in it: only its changes, or only its commits, are new. whole() says if something is missing.
      await tryPlain(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+refs/heads/*:${incoming}/heads/*`]);
      if (about.work) await tryPlain(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+${WORK_REF}:${incoming}/work`]);
    }
    await whole(root, { ...about, heads: [{ name: about.branch, sha: about.tip }] }, p.offer);
    const unpushed = Number((await git(root, ['rev-list', '--count', about.tip, '--not', '--remotes=origin'])).trim());
    if (signal?.aborted) throw new Error('Stopped');
    if (unpushed || about.work) await keepStart(root, chat, { tip: about.tip, ...(about.work ? { work: about.work } : {}) }, deps.alive);
    return { branch: about.branch, tip: about.tip, unpushed, changed: about.work ? about.changed : 0, secrets: about.secrets, ...(about.work ? { work: about.work } : {}), ...(about.workLeft ? { workLeft: true } : {}) };
  } finally {
    await dropRefs(root, incoming).catch(() => undefined);
    await removeDir(stage).catch(() => undefined);
  }
}

const tryPlain = (root: string, args: readonly string[]): Promise<unknown> => plain(root, args).catch(() => undefined);
