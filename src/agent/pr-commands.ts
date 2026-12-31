import os from 'node:os';
import path from 'node:path';
import { segments, words } from './read-only.js';

/**
 * Which existing pull requests a shell command works on (`gh pr review 12`, `gh pr merge <url>`, a
 * fetch of `pull/12/head`), read from the command alone, nothing run. Only reading about one
 * (`gh pr view`, `list`, `checks`) or naming one in some text is not work on it. Pure.
 */

export interface PrTouch {
  /** The pull request's number, or the Actions run (`run`) that belongs to one. */
  readonly number?: number;
  readonly run?: number;
  /** The repository as the command named it: a URL, or [host/]owner/repo. */
  readonly repo?: string;
  /** Without `repo`: the folder it ran in, whose origin says it. */
  readonly dir: string;
}

/** `gh pr` commands that work on a pull request. */
const PR_WORK = new Set(['review', 'merge', 'checkout', 'co', 'diff', 'ready', 'update-branch', 'close', 'reopen']);
/** Their flags that take a value (so `--body 12` is no number of a pull request). */
const VALUE_FLAGS = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '-R', '--repo', '--match-head-commit', '-A', '--author-email', '--branch', '--color', '-e', '--exclude', '-j', '--job']);
const PR_URL = /^(https?:\/\/[^/\s]+\/[\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const API_PULL = /^\/?repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)\/(?:merge|reviews|update-branch)\b/;
const API_RUN = /^\/?repos\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/(?:approve|rerun|rerun-failed-jobs)$/;
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;

const resolveFrom = (base: string, p: string): string => path.resolve(base, p.replace(/^~(?=$|\/)/, os.homedir()));

/** The value of a flag, given as `-R x`, `-Rx`, `--repo x` or `--repo=x`. */
function flag(args: readonly string[], short: string, long: string): string | undefined {
  for (const [i, a] of args.entries()) {
    if (a === short || a === long) return args[i + 1];
    if (a.startsWith(`${long}=`)) return a.slice(long.length + 1);
    if (!a.startsWith('--') && a.startsWith(short) && a.length > short.length) return a.slice(short.length);
  }
  return undefined;
}

/** The words that aren't flags or their values. */
function positional(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (VALUE_FLAGS.has(args[i]!)) i++;
    else if (!args[i]!.startsWith('-')) out.push(args[i]!);
  }
  return out;
}

const digits = (word: string | undefined): number | undefined => (word && /^#?\d+$/.test(word) ? Number(word.replace('#', '')) : undefined);

/** What `gh api` changes: a review or a merge of a pull request, or an Actions run it starts. */
function apiTouch(args: readonly string[], dir: string): PrTouch | undefined {
  const method = flag(args, '-X', '--method')?.toUpperCase();
  const sends = args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a));
  if (method ? method === 'GET' : !sends) return undefined;
  const host = flag(args, '\0', '--hostname');
  for (const a of args) {
    const at = API_PULL.exec(a);
    const run = at ? undefined : API_RUN.exec(a);
    const hit = at ?? run;
    if (hit) return { ...(at ? { number: Number(at[2]) } : { run: Number(run![2]) }), repo: `${host ? `${host}/` : ''}${hit[1]}`, dir };
  }
  return undefined;
}

function ghTouch(args: readonly string[], dir: string, envRepo: string | undefined): PrTouch | undefined {
  if (args.includes('--help')) return undefined;
  if (args[0] === 'api') return apiTouch(args.slice(1), dir);
  const [what, sub, target] = positional(args);
  const repo = flag(args, '-R', '--repo') ?? envRepo;
  const at = { ...(repo ? { repo } : {}), dir };
  if (what === 'run' && sub === 'rerun') {
    const run = digits(target);
    return run === undefined ? undefined : { run, ...at };
  }
  if (what !== 'pr' || !sub || !PR_WORK.has(sub)) return undefined;
  const url = target ? PR_URL.exec(target) : null;
  if (url) return { number: Number(url[2]), repo: url[1]!, dir };
  const number = digits(target);
  return number === undefined ? undefined : { number, ...at };
}

/** `git fetch origin pull/12/head[:branch]`: checking a pull request out by hand. */
function gitTouch(args: readonly string[], cwd: string): PrTouch | undefined {
  let dir = cwd;
  let i = 0;
  for (; args[i]?.startsWith('-'); i++) {
    if (args[i] === '-C' && args[i + 1]) dir = resolveFrom(dir, args[i + 1]!);
    if (args[i] === '-C' || args[i] === '-c') i++;
  }
  if (args[i] !== 'fetch' && args[i] !== 'pull') return undefined;
  const rest = args.slice(i + 1);
  const number = rest.map((a) => /^\+?(?:refs\/)?pull\/(\d+)\/(?:head|merge)(?::|$)/.exec(a)?.[1]).find(Boolean);
  const url = rest.find((a) => /^(https?:\/\/|ssh:\/\/|git@)/.test(a));
  return number ? { number: Number(number), ...(url ? { repo: url } : {}), dir } : undefined;
}

/** The pull requests a command works on, and the folder the shell is in after it (following `cd X`). */
export function prTouches(command: string, cwd: string): { readonly touches: readonly PrTouch[]; readonly cwd: string } {
  // What a heredoc holds is text, and a comment's apostrophe opens no quote.
  const bare = command.replace(HEREDOC, '<<$2$3');
  const parts = segments(bare) ?? segments(bare.replace(/^\s*#.*$/gm, '')) ?? [];
  const touches: PrTouch[] = [];
  let here = cwd;
  for (const part of parts) {
    const all = words(part.replace(/^[({]\s*/, ''));
    const first = all.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w));
    if (first < 0) continue;
    const [program, ...args] = all.slice(first);
    const envRepo = all.slice(0, first).find((w) => w.startsWith('GH_REPO='))?.slice('GH_REPO='.length);
    if (program === 'cd' && args[0] && !/[$`]/.test(args[0]) && args[0] !== '-') here = resolveFrom(here, args[0]);
    const touch = program === 'gh' ? ghTouch(args, here, envRepo) : program === 'git' ? gitTouch(args, here) : undefined;
    if (touch && !/[$`]/.test(touch.repo ?? '')) touches.push(touch);
  }
  return { touches, cwd: here };
}
