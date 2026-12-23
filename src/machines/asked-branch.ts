import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, gitInput, tryGit } from '../workspaces/git.js';

/**
 * A branch an agent on a factory wants pushed with this computer's GitHub sign-in (BLG-1747), as a git
 * bundle. The factory is taken as hostile: what the card shows is read here, from the bundle, and the
 * commit shown is the one pushed. It is opened in a throwaway repository that only reads this
 * project's objects, so nothing of it is in your project, before your answer or after. Never forced,
 * and never to the default branch.
 */

const GIT_MS = 60_000;
const PUSH_MS = 120_000;
const SHOWN_COMMITS = 20;
const SHOWN_FILES = 60;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
/** Characters that hide or reorder what the card shows. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
/** What GitHub (or GitLab) runs by itself once it is pushed. */
const RUNS_THERE = /^(\.github\/(workflows|actions)\/|\.gitlab-ci|\.circleci\/)/;

/** Why the branch can't be offered, for the agent. */
export class BranchRefused extends Error {}

export interface OfferedBranch {
  /** The commits, the files and where it goes, for the card. */
  readonly detail: string;
  /** It changes what the server runs. */
  readonly runsThere: boolean;
  /** Push exactly the commit shown → what the agent hears. */
  readonly push: () => Promise<string>;
  readonly close: () => void;
}

const shown = (text: string, max: number): string => {
  const clean = text.replace(HIDDEN, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
const lines = (out: string): string[] => out.split('\n').filter(Boolean);
/** An address without a password written in it. */
const address = (url: string): string => shown(url.replace(/\/\/[^/@]*@/, '//'), 300);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the server has now: its default branch, and each branch's commit. Undefined: it didn't say. */
async function onServer(root: string, url: string): Promise<{ readonly head: string; readonly branches: ReadonlyMap<string, string> } | undefined> {
  const out = await git(root, ['ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*'], GIT_MS).catch(() => undefined);
  const head = out && /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out)?.[1];
  if (!out || !head) return undefined;
  return { head, branches: new Map(lines(out).flatMap((l) => ((m) => (m ? [[m[2]!, m[1]!] as const] : []))(/^([0-9a-f]{40,64})\trefs\/heads\/(.+)$/.exec(l)))) };
}

export async function openBranch(root: string, base: string | undefined, branch: string, bundle: string): Promise<OfferedBranch> {
  if (!NAME.test(branch) || (await tryGit(root, ['check-ref-format', '--branch', branch])) === undefined) throw new BranchRefused('That is not a branch name that can be pushed from there.');
  const url = (await tryGit(root, ['remote', 'get-url', '--push', 'origin']))?.trim();
  const objects = (await tryGit(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']))?.trim();
  if (!url || !objects) throw new BranchRefused('That project has no git origin there to push to.');
  const server = await onServer(root, url);
  if (!server) throw new BranchRefused('That computer couldn’t ask the project’s origin which branch is its default, so nothing is pushed.');
  if ([server.head, 'main', 'master', ...(base ? [base.replace(/^origin\//, '')] : [])].some((b) => b.toLowerCase() === branch.toLowerCase())) throw new BranchRefused(`${branch} is the project’s default branch: it is never pushed this way. Use a branch of its own and a pull request.`);
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-branch-'));
  const close = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const repo = path.join(dir, 'repo');
    const file = path.join(dir, 'sent.bundle');
    writeFileSync(file, Buffer.from(bundle, 'base64'), { mode: 0o600 });
    mkdirSync(repo);
    // No template: its hooks are not this branch's business.
    await git(repo, ['init', '-q', '--bare', '--template=']);
    mkdirSync(path.join(repo, 'objects', 'info'), { recursive: true });
    writeFileSync(path.join(repo, 'objects', 'info', 'alternates'), `${objects}\n`);
    const ref = `refs/heads/${branch}`;
    const heads = lines((await tryGit(repo, ['bundle', 'list-heads', file])) ?? '');
    if (heads.length !== 1 || heads[0]!.split(' ')[1] !== ref) throw new BranchRefused('What was sent is not that one branch.');
    const take = (): Promise<string | undefined> => tryGit(repo, ['-c', 'fetch.fsckObjects=true', 'fetch', '-q', '--no-tags', file, `${ref}:${ref}`]);
    // Built on commits this clone hasn't fetched yet: origin's, got once.
    if ((await take()) === undefined && ((await tryGit(root, ['fetch', '--quiet', 'origin'])) === undefined || (await take()) === undefined)) throw new BranchRefused('Its commits don’t fit that project there: they build on commits its origin does not have.');
    const tip = (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
    // Only what the server has now counts as there, never what this clone remembers of it. Commits this clone lacks are left out: more shows then, never less.
    const present = await gitInput(repo, ['cat-file', '--batch-check'], [...server.branches.values()].join('\n'), GIT_MS);
    const known = lines(present).flatMap((l) => (l.endsWith(' missing') ? [] : [l.split(' ')[0]!]));
    const range = [tip, ...known.map((sha) => `^${sha}`)].join('\n');
    const count = Number((await gitInput(repo, ['rev-list', '--count', '--stdin'], range, GIT_MS)).trim());
    if (!count) throw new BranchRefused('Origin has all of its commits already.');
    // Names through this project's own .mailmap (its objects are shared), never one that came with the branch.
    const mailmap = (await tryGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD:.mailmap']))?.trim() ?? '';
    const commits = lines(await gitInput(repo, ['-c', `mailmap.blob=${mailmap}`, 'log', '-n', String(SHOWN_COMMITS), '--format=%h%x1f%aN%x1f%s', '--stdin'], range, GIT_MS)).map((l) => l.split('\x1f'));
    const there = server.branches.get(branch);
    const from = [there, server.branches.get(server.head)].find((sha) => sha !== undefined && known.includes(sha));
    const since = from ? (await tryGit(repo, ['merge-base', tip, from]))?.trim() : undefined;
    // None in common (a history of its own): all of its files.
    const empty = (await gitInput(repo, ['hash-object', '-t', 'tree', '--stdin'], '')).trim();
    const files = (await git(repo, ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', since ?? empty, tip], GIT_MS))
      .split('\0')
      .filter(Boolean)
      .map((f) => f.split('\t'));
    // Pushed too, though a later commit takes it back: a file (a key, say) stays in the history.
    const last = new Set(files.map((f) => f[2]));
    const between = [...new Set((await gitInput(repo, ['log', '--format=', '--name-only', '-z', '--no-renames', '-m', '--stdin'], range, GIT_MS)).split('\0').map((n) => n.trim()).filter(Boolean))].filter((n) => !last.has(n));
    const more = (all: number, some: number, word: string): string[] => (all > some ? [`… and ${plural(all - some, `more ${word}`)}`] : []);
    // What the server runs comes first, so it is never among the ones left out.
    const sorted = [...files].sort((a, b) => Number(RUNS_THERE.test(b[2] ?? '')) - Number(RUNS_THERE.test(a[2] ?? '')));
    const detail = [
      `${branch} → ${address(url)} (${there ? 'adds to the branch there' : 'a new branch'})`,
      '',
      plural(count, 'commit'),
      ...commits.map(([sha, who, subject]) => `  ${sha} ${shown(who ?? '', 60)}: ${shown(subject ?? '', 120)}`),
      ...more(count, commits.length, 'commit').map((l) => `  ${l}`),
      '',
      plural(files.length, 'file'),
      ...sorted.slice(0, SHOWN_FILES).map(([plus, minus, name]) => `  ${plus === '-' ? 'binary' : `+${plus} −${minus}`} ${shown(name ?? '', 200)}`),
      ...more(files.length, SHOWN_FILES, 'file').map((l) => `  ${l}`),
      ...(between.length ? ['', `${plural(between.length, 'file')} changed on the way and changed back, still in its history`, ...between.slice(0, SHOWN_COMMITS).map((n) => `  ${shown(n, 200)}`), ...more(between.length, SHOWN_COMMITS, 'file').map((l) => `  ${l}`)] : []),
    ].join('\n');
    const push = async (): Promise<string> => {
      try {
        await git(repo, ['-c', 'push.followTags=false', 'push', '--', url, `${tip}:${ref}`], PUSH_MS);
      } catch (err) {
        const why = lines(err instanceof Error ? err.message : String(err)).find((l) => /^\s*(error|fatal|!|remote:)/.test(l)) ?? 'git refused it';
        throw new BranchRefused(`The push did not go through: ${address(why)}`);
      }
      // So the project knows the branch is there; the push stands without it.
      await tryGit(root, ['fetch', '--quiet', '--no-tags', 'origin', `+${ref}:refs/remotes/origin/${branch}`]);
      return `Pushed ${branch} (${tip.slice(0, 9)}, ${plural(count, 'commit')}) to ${address(url)}.`;
    };
    return { detail, runsThere: [...files.map((f) => f[2] ?? ''), ...between].some((n) => RUNS_THERE.test(n)), push, close };
  } catch (err) {
    close();
    throw err;
  }
}
