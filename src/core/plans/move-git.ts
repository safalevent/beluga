import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, hasRemote, tryGit } from '../../workspaces/git.js';
import type { CmRunner } from '../../workspaces/plastic.js';
import { branchOnServer } from '../../workspaces/plastic-tasks.js';
import type { PlanBranches } from './move.js';

/**
 * A moving plan's branches between two clones of its project (BLG-806): pushed to their origin
 * when the project has one (the other computer fetches them), else (or when this computer has no
 * sign-in to push there) carried in a git bundle over the link. Fetching never overwrites a branch there that went another way (no force).
 */

/** A bundle bigger than this doesn't go over the link: the project needs an origin to move it. */
export const MAX_BUNDLE = 64 * 1024 * 1024;
const PUSH_MS = 120_000;

/** The branches that are here (a passed task's may be gone). */
export async function localBranches(root: string, branches: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const b of branches) if ((await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) !== undefined) out.push(b);
  return out;
}

/**
 * Send them off: pushed to origin, or bundled. `cm`: a Plastic project's (no git), whose branches
 * are on its server already (each turn checks in there): the server is the origin. `noPush`: always
 * bundled, so nothing appears on origin that you didn't push.
 */
export async function sendBranches(root: string, branches: readonly string[], cm?: CmRunner, opts: { readonly noPush?: boolean } = {}): Promise<PlanBranches | undefined> {
  if (cm) return branches.length ? { branches: [...branches], via: 'origin' } : undefined;
  const here = await localBranches(root, branches);
  if (!here.length) return undefined;
  if (opts.noPush) return bundled(root, here, await hasRemote(root), 'What its branch adds is too big to send over the link. Beluga pushed nothing: push the branch to origin yourself, then run it again');
  if (await hasRemote(root)) {
    try {
      await git(root, ['push', 'origin', ...here.map((b) => `refs/heads/${b}:refs/heads/${b}`)], PUSH_MS);
      return { branches: here, via: 'origin' };
    } catch (err) {
      // No sign-in here for origin (a factory whose member has none): the link carries them.
      if (noSignIn(err)) return bundled(root, here, true);
      // A branch whose history changed here (a rebase) is refused by origin: say what to do, for a plan or a worktree (BLG-1426).
      throw new Error(`Couldn’t push ${here.length === 1 ? `its branch ${here[0]}` : `its branches (${here.join(', ')})`} to origin: ${firstLine(err)}. If its history changed here, push it to origin yourself, then move it again`);
    }
  }
  return bundled(root, here, false);
}

/** Origin didn't let this computer in: no sign-in, or one that may not push there. A push it refused for what's in it is not this. */
export const noSignIn = (err: unknown): boolean => {
  const text = err instanceof Error ? err.message : String(err);
  return !/\[(remote )?rejected\]/.test(text) && /could not read (Username|Password)|terminal prompts disabled|Authentication failed|Invalid username or (password|token)|Permission denied|Permission to .+ denied|returned error: 40[13]|Repository not found|Host key verification failed/i.test(text);
};

/**
 * What a bundle of `here` leaves out, as origin has it. Never a commit that holds one of their tips:
 * git drops a branch with nothing new from a bundle, and it would not arrive.
 */
export async function onOrigin(root: string, here: readonly string[]): Promise<string[]> {
  const refs = (await git(root, ['for-each-ref', '--format=^%(refname)', ...here.flatMap((b) => ['--no-contains', `refs/heads/${b}`]), 'refs/remotes/origin'])).split('\n').filter(Boolean);
  const [only] = here;
  // A branch that is all on origin goes as its last commit.
  const whole = here.length === 1 && Boolean((await git(root, ['for-each-ref', '--count=1', '--contains', `refs/heads/${only}`, 'refs/remotes/origin'])).trim());
  const before = whole ? await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${only}~1`]) : undefined;
  return [...refs, ...(before ? [`^${before.trim()}`] : [])];
}

/** The branches as a bundle. `hasOrigin`: the other computer fetches from the same origin, so what origin has stays out. */
async function bundled(root: string, here: readonly string[], hasOrigin: boolean, tooBig = 'Its branches are too big to send over the link: give the project an origin (a GitHub repo) and move it again'): Promise<PlanBranches> {
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-move-'));
  try {
    const file = path.join(dir, 'plan.bundle');
    await git(root, ['bundle', 'create', file, ...here, ...(hasOrigin ? await onOrigin(root, here) : [])], PUSH_MS);
    if (statSync(file).size > MAX_BUNDLE) {
      // A project a member's computer sent (machines/bring-land.ts): that computer has those commits, so only what's new goes.
      const theirs = (await git(root, ['for-each-ref', '--format=^%(refname)', 'refs/beluga/sent'])).split('\n').filter(Boolean);
      // A bundle can't be empty: with nothing new, the last commit goes alone.
      const fresh = theirs.length ? Number((await git(root, ['rev-list', '--count', ...here, ...theirs])).trim()) : 0;
      if (theirs.length) await git(root, ['bundle', 'create', file, ...(fresh ? [...here, ...theirs] : ['-1', ...here])], PUSH_MS);
    }
    if (statSync(file).size > MAX_BUNDLE) throw new Error(tooBig);
    return { branches: here, via: 'bundle', bundle: readFileSync(file).toString('base64') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One sent branch, taken in under a name of its own (a copy: BLG-1768). A branch here with its old name is never touched. */
export async function takeBranchAs(root: string, sent: PlanBranches, name: string): Promise<void> {
  const [branch] = sent.branches;
  if (!branch || sent.via !== 'bundle') throw new Error('That copy has no branch to take in');
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-copy-'));
  try {
    const from = path.join(dir, 'copy.bundle');
    writeFileSync(from, Buffer.from(sent.bundle, 'base64'), { mode: 0o600 });
    // It leaves out what origin has: got from there when this clone is behind.
    if ((await hasRemote(root)) && (await tryGit(root, ['bundle', 'verify', '--quiet', from])) === undefined) await tryGit(root, ['fetch', '--quiet', 'origin']);
    await git(root, ['fetch', from, `refs/heads/${branch}:refs/heads/${name}`], PUSH_MS).catch((err: unknown) => {
      throw new Error(`Couldn’t take in its branch ${branch}: ${said(err)}`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Take them in here → the branches that weren't here before (taken out again if the move doesn't
 * finish). Each branch on its own: one here that went another way (or is checked out) stays as it
 * is, and the rest still come. `kept`: hears where work of a branch here that a bundle would replace
 * was kept (no origin has it, so nothing else would).
 */

export async function takeBranches(root: string, sent: PlanBranches, { force = false, cm, kept }: { force?: boolean; cm?: CmRunner; kept?: string[] } = {}): Promise<string[]> {
  if (cm) {
    // A Plastic project's: nothing to fetch, the server has them (or the move stops here).
    if (sent.via !== 'origin') throw new Error('A Plastic project’s branches come from its server, not a bundle (update Beluga on both computers)');
    for (const b of sent.branches) if (!(await branchOnServer(cm, root, b))) throw new Error(`The Plastic server doesn’t have ${b}: check it in on the other computer, then move it again`);
    return [];
  }
  if (force) {
    // A worktree has a branch of its own: the project's default one is never replaced by what another computer sent.
    const head = (await tryGit(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim().replace(/^origin\//, '');
    const base = sent.branches.find((b) => b === head || b === 'main' || b === 'master');
    if (base) throw new Error(`${base} is this project’s main branch, so it can’t be brought here as a worktree’s`);
  }
  const before = new Set(await localBranches(root, sent.branches));
  const dir = sent.via === 'bundle' ? mkdtempSync(path.join(tmpdir(), 'beluga-move-')) : undefined;
  try {
    const from = dir ? path.join(dir, 'plan.bundle') : 'origin';
    if (dir && sent.via === 'bundle') {
      writeFileSync(from, Buffer.from(sent.bundle, 'base64'), { mode: 0o600 });
      // It leaves out what origin has: got from there when this clone is behind.
      if ((await hasRemote(root)) && (await tryGit(root, ['bundle', 'verify', '--quiet', from])) === undefined) await tryGit(root, ['fetch', '--quiet', 'origin']);
    }
    for (const b of sent.branches) {
      const was = dir && force && kept && before.has(b) ? await tryGit(root, ['rev-parse', `refs/heads/${b}`]) : undefined;
      // `force`: what's sent is the one true copy (a worktree moving back, BLG-1426): a branch left here by its
      // earlier move is brought up to it even after a rebase there, and one that can't be is said, never kept quietly.
      await git(root, ['fetch', from, `${force ? '+' : ''}refs/heads/${b}:refs/heads/${b}`], PUSH_MS).catch((err: unknown) => {
        if (before.has(b) && !force) return;
        if (before.has(b)) throw new Error(`Its branch ${b} is here already and couldn’t be brought up to date (is it checked out in another worktree here?): ${said(err)}`);
        throw new Error(dir ? `Couldn’t take in its branch ${b}: ${said(err)}` : `Couldn’t fetch its branch ${b} from origin: ${said(err)}`);
      });
      const old = was?.trim();
      if (old && (await tryGit(root, ['merge-base', '--is-ancestor', old, `refs/heads/${b}`])) === undefined) {
        const name = `${b}-before-${old.slice(0, 8)}`;
        await git(root, ['branch', '--no-track', '--force', '--', name, old]);
        kept!.push(name);
      }
    }
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  return sent.branches.filter((b) => !before.has(b));
}

/** Branches a move brought that it didn't finish: taken out again (only ones it made). */
export async function dropBranches(root: string, branches: readonly string[]): Promise<void> {
  for (const b of branches) await tryGit(root, ['branch', '-D', b]);
}

const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;

/** What git said that matters: its error or fatal line, else its first (fetch's first line is only "From …"). */
const said = (err: unknown): string => {
  const lines = (err instanceof Error ? err.message : String(err)).split('\n');
  return (lines.find((l) => /^\s*(error|fatal|!)/.test(l)) ?? lines[0]!).trim();
};
