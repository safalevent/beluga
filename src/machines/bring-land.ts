import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { type Received, keepReceived, receivedFrom, rootCommit } from '../core/sent-projects.js';
import { type BringOffer, type BringProject, type SentAbout } from '../shared/bring.js';
import { git, gitInput, tryGit } from '../workspaces/git.js';
import { WORK_REF, mb } from './bring-pack.js';
import { type Arrived, type BringReceiver, removeDir } from './bring-receive.js';

/**
 * A project a member's computer sent, put in the factory's projects folder: made whole in a folder
 * of its own beside it and moved into place at the end, so a lost link or Stop leaves nothing. One
 * they sent before is found by the id their computer keeps for it and only ever moved forward: a
 * branch that has other work here stays as it is, and the chat says so. A bundle is only commits and
 * refs: no hook and no config comes with it, and none here runs while it's unpacked.
 */

const UNPACK_MS = 15 * 60_000;
const STAGE = '.beluga-bringing-';
/** A stage folder this old was left by a Beluga that ended halfway. */
const STAGE_OLD_MS = 6 * 60 * 60_000;
/** The branches as the sender's computer last had them. */
export const SENT_REFS = 'refs/beluga/sent';
const INCOMING = 'refs/beluga/incoming';
/** Large files kept out of git (LFS) aren't in a bundle: their pointers stay, and git doesn't stop for them. */
const QUIET_ENV = { GIT_LFS_SKIP_SMUDGE: '1' };

/** git with no hook of any kind, and nothing but a file on this computer to fetch from. */
export const plain = (cwd: string, args: readonly string[]): Promise<string> => git(cwd, ['-c', `core.hooksPath=${path.join(cwd, '.git', 'beluga-no-hooks')}`, '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always', '-c', 'gc.auto=0', ...args], UNPACK_MS, QUIET_ENV);

export interface SentHere {
  readonly projectId: string;
  readonly root: string;
  /** It wasn't here before. */
  readonly fresh: boolean;
  /** What crossed the link. */
  readonly bytes: number;
  /** The branch its main folder is on there. */
  readonly branch?: string;
  /** Its changes not committed: how many files, on which branch here. */
  readonly work?: { readonly changed: number; readonly branch: string; readonly commit: string };
  readonly workLeft?: boolean;
  readonly secrets: number;
  /** Branches with other work here: not brought up to date. */
  readonly kept: readonly string[];
  /** It's here from before, and what's new couldn't come: why. */
  readonly stale?: string;
}

export interface LandDeps {
  readonly by: string;
  readonly receiver: BringReceiver;
  /** The projects folder, made if needed. */
  readonly folder: () => string;
  readonly projects: () => ReadonlyArray<{ readonly id: string; readonly root: string }>;
  readonly addProject: (dir: string) => Promise<{ readonly id: string } | { readonly error: string }>;
}

export type Sendable = BringProject & { readonly offer: BringOffer };

export const has = async (root: string, sha: string): Promise<boolean> => (await tryGit(root, ['cat-file', '-e', `${sha}^{commit}`])) !== undefined;
const refAt = async (root: string, ref: string): Promise<string | undefined> => (await tryGit(root, ['rev-parse', '--verify', '--quiet', ref]))?.trim() || undefined;
const isIn = async (root: string, older: string, newer: string): Promise<boolean> => (await tryGit(root, ['merge-base', '--is-ancestor', older, newer])) !== undefined;

/** Everything it says is there is there, whole. */
export async function whole(root: string, about: SentAbout, offer: BringOffer): Promise<void> {
  const tips = [...about.heads.map((h) => h.sha), ...(about.work ? [about.work] : [])];
  for (const sha of tips) if (!(await has(root, sha))) throw new Error('not all of its commits came over');
  if (about.work && (await refAt(root, `${about.work}^1`)) !== about.tip) throw new Error('its changes not committed don’t fit its last commit');
  if (!(await isIn(root, offer.project.root, about.tip))) throw new Error('what came over isn’t the project that was offered');
}

const sentRefs = (heads: SentAbout['heads']): string => heads.map((h) => `update ${SENT_REFS}/${h.name} ${h.sha}\n`).join('');

/** The changes not committed as a branch: their commit is made the same each time, so the same changes are the same branch. One that's here stays, with whatever was done on it. */
async function workBranch(root: string, about: SentAbout): Promise<string | undefined> {
  if (!about.work) return undefined;
  const name = `not-committed/${about.work.slice(0, 10)}`;
  if (!(await refAt(root, `refs/heads/${name}`))) await git(root, ['update-ref', `refs/heads/${name}`, about.work]);
  return name;
}

/** A new repository at `repo` from what came. */
export async function makeRepo(repo: string, arrived: Arrived, offer: BringOffer): Promise<void> {
  const { about, file } = arrived;
  if (!file) throw new Error('nothing came over');
  await mkdir(repo, { recursive: true, mode: 0o755 });
  await git(repo, ['init', '--quiet']);
  await git(repo, ['symbolic-ref', 'HEAD', `refs/heads/${about.branch}`]);
  await plain(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+refs/heads/*:${INCOMING}/*`, '+refs/tags/*:refs/tags/*']);
  if (about.work) await plain(repo, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+${WORK_REF}:${WORK_REF}`]);
  await whole(repo, about, offer);
  await gitInput(repo, ['update-ref', '--stdin'], about.heads.map((h) => `create refs/heads/${h.name} ${h.sha}\n`).join('') + sentRefs(about.heads));
  await dropRefs(repo, INCOMING);
  await plain(repo, ['reset', '--quiet', '--hard', about.tip]);
}

export async function dropRefs(root: string, prefix: string): Promise<void> {
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', prefix])).split('\n').filter(Boolean);
  if (refs.length) await gitInput(root, ['update-ref', '--stdin'], refs.map((r) => `delete ${r}\n`).join(''));
}

/** The branches checked out somewhere, and where. */
async function checkedOut(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let at = '';
  for (const l of (await git(root, ['worktree', 'list', '--porcelain'])).split('\n')) {
    if (l.startsWith('worktree ')) at = l.slice('worktree '.length);
    else if (l.startsWith('branch refs/heads/')) out.set(l.slice('branch refs/heads/'.length), at);
  }
  return out;
}

/** What came brought into the project at `root`: each branch only moved forward. → the branches that have other work here. */
export async function updateRepo(root: string, arrived: Arrived, offer: BringOffer): Promise<string[]> {
  const { about, file } = arrived;
  try {
    if (file) {
      await plain(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+refs/heads/*:${INCOMING}/*`]).catch(async (err: unknown) => {
        // Only its changes not committed are new: the bundle has no branch.
        if (!about.work) throw err;
      });
      if (about.work) await plain(root, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--', file, `+${WORK_REF}:${WORK_REF}`]).catch(() => undefined);
      // A tag here that points elsewhere stays as it is.
      await plain(root, ['fetch', '--quiet', '--no-write-fetch-head', '--', file, 'refs/tags/*:refs/tags/*']).catch(() => undefined);
    }
    await whole(root, about, offer);
    const kept: string[] = [];
    const out = await checkedOut(root);
    const main = path.resolve(root);
    for (const h of about.heads) {
      // As it was the last time: whatever happened to it here since stays.
      if ((await refAt(root, `${SENT_REFS}/${h.name}`)) === h.sha) continue;
      const now = await refAt(root, `refs/heads/${h.name}`);
      if (now === h.sha || (now && (await isIn(root, h.sha, now)))) continue;
      const forward = !now || (await isIn(root, now, h.sha));
      const at = out.get(h.name);
      const moved = !forward
        ? false
        : !at
          ? await git(root, ['update-ref', `refs/heads/${h.name}`, h.sha, now ?? '0'.repeat(40)]).then(() => true, () => false)
          : path.resolve(at) === main
            ? await plain(root, ['merge', '--quiet', '--ff-only', h.sha]).then(() => true, () => false)
            : false;
      if (!moved) kept.push(h.name);
    }
    await dropRefs(root, SENT_REFS);
    await gitInput(root, ['update-ref', '--stdin'], sentRefs(about.heads));
    return kept;
  } finally {
    await dropRefs(root, INCOMING).catch(() => undefined);
  }
}

/** Stage folders a Beluga that ended halfway left behind. */
async function sweep(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!name.startsWith(STAGE)) continue;
    const at = path.join(folder, name);
    const old = await stat(at).then((s) => Date.now() - s.mtimeMs > STAGE_OLD_MS, () => false);
    if (old) await removeDir(at).catch(() => undefined);
  }
}

/** A folder name for it that nothing has: its own name, or `name-2`. */
function freeFolder(folder: string, name: string): string {
  const safe = name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'project';
  for (let i = 1; ; i++) {
    const at = path.join(folder, i === 1 ? safe : `${safe}-${i}`);
    if (!existsSync(at)) return at;
  }
}

/** The project here that member `by` sent before as this one. */
export function sentBefore(p: BringProject, deps: Pick<LandDeps, 'by' | 'projects'>): { readonly id: string; readonly root: string; readonly record: Received } | undefined {
  const record = p.offer && receivedFrom(deps.by, p.offer.project.id);
  if (!record || record.project.root !== p.offer!.project.root) return undefined;
  const here = deps.projects().find((x) => x.root && path.resolve(x.root) === record.path);
  return here && { id: here.id, root: here.root, record };
}

const lanes = new Map<string, Promise<unknown>>();

/** Get it from the sender's computer (or what's new of it). One at a time for each project of a member. */
export async function landSent(p: Sendable, deps: LandDeps, say: (doing: string) => void, signal?: AbortSignal): Promise<SentHere> {
  const key = `${deps.by} ${p.offer.project.id}`;
  const before = lanes.get(key);
  const turn = (async () => {
    await before?.catch(() => undefined);
    if (signal?.aborted) throw new Error('Stopped');
    return land(p, deps, say, signal);
  })();
  lanes.set(key, turn);
  try {
    return await turn;
  } finally {
    if (lanes.get(key) === turn) lanes.delete(key);
  }
}

async function land(p: Sendable, deps: LandDeps, say: (doing: string) => void, signal?: AbortSignal): Promise<SentHere> {
  const { offer } = p;
  const known = sentBefore(p, deps);
  // Its folder may hold another project by now: then it's sent as new.
  const here = known && (await has(known.root, offer.project.root)) ? known : undefined;
  if (here && !p.changed && (await sentAlready(here.root, offer.tip))) {
    return { projectId: here.id, root: here.root, fresh: false, bytes: 0, secrets: 0, kept: [] };
  }
  const folder = deps.folder();
  await sweep(folder);
  const stage = path.join(folder, `${STAGE}${randomUUID()}`);
  try {
    say(`Asking your computer for ${p.name}`);
    const have = here ? (await git(here.root, ['for-each-ref', '--count=1000', '--format=%(objectname)', SENT_REFS])).split('\n').filter((s) => /^[0-9a-f]{40}$/.test(s)) : [];
    const arrived = await deps.receiver.want(offer.id, stage, { have: [...new Set(have)], ...(signal ? { signal } : {}), onBytes: (got, size) => say(`Getting ${p.name} from your computer: ${mb(got)} of ${mb(size)}`) });
    say(`Unpacking ${p.name}`);
    const { about } = arrived;
    const told = (root: string, kept: readonly string[], work: string | undefined): Omit<SentHere, 'projectId' | 'fresh'> => ({ root, bytes: arrived.size, branch: about.branch, secrets: about.secrets, kept, ...(work ? { work: { changed: about.changed, branch: work, commit: about.work!.slice(0, 10) } } : {}), ...(about.workLeft ? { workLeft: true } : {}) });
    if (here) {
      const kept = await updateRepo(here.root, arrived, offer);
      return { projectId: here.id, fresh: false, ...told(here.root, kept, await workBranch(here.root, about)) };
    }
    const repo = path.join(stage, 'project');
    await makeRepo(repo, arrived, offer);
    if ((await rootCommit(repo)) !== offer.project.root) throw new Error('what came over isn’t the project that was offered');
    const work = await workBranch(repo, about);
    // From here it goes in whole: Stop no longer takes it back.
    if (signal?.aborted) throw new Error('Stopped');
    const target = freeFolder(folder, p.name);
    await rename(repo, target);
    const added = await deps.addProject(target);
    if ('error' in added) {
      await removeDir(target);
      throw new Error(`it couldn’t be added to the projects: ${added.error}`);
    }
    keepReceived({ path: target, project: offer.project, by: deps.by, ...(p.origin ? { origin: p.origin } : {}) });
    const root = deps.projects().find((x) => x.id === added.id)?.root ?? target;
    return { projectId: added.id, fresh: true, ...told(root, [], work) };
  } catch (err) {
    if (!here || signal?.aborted) throw err;
    return { projectId: here.id, root: here.root, fresh: false, bytes: 0, secrets: 0, kept: [], stale: err instanceof Error ? err.message.split('\n')[0]! : String(err) };
  } finally {
    deps.receiver.over(offer.id);
    await removeDir(stage).catch(() => undefined);
  }
}

/** A branch as their computer last had it is at `tip`: there's nothing new to get. */
const sentAlready = async (root: string, tip: string): Promise<boolean> => Boolean((await git(root, ['for-each-ref', `--points-at=${tip}`, '--format=%(refname)', SENT_REFS])).trim());
