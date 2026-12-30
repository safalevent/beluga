import type { GhRunner, GitHubRepo } from '../../../workspaces/github.js';
import { MINUTE, type TriggerEvent, isObj, num, str } from './types.js';

/** What the GitHub events share: asking gh, and what one thing it answered becomes (github.ts, github-more.ts). */

/** The pull request, or branch, something is about: a whale's own run may have made it. */
export interface Made {
  readonly number?: number;
  readonly branch?: string;
}

/** One thing GitHub has now, with how to make its event. */
export interface Seen {
  readonly id: string;
  readonly at: number;
  /** Who did it (a login). */
  readonly by?: string;
  readonly made?: Made;
  readonly event?: () => Promise<(TriggerEvent & { readonly made?: Made }) | undefined>;
}

/** What one look brought. `states`: how each pull request stands, for the events that fire on a change. */
export interface Found {
  readonly items: readonly Seen[];
  readonly states?: Readonly<Record<string, string>>;
}

/** It can't look, and time alone won't help: the words say what to do. */
export class GitHubTrouble extends Error {}

/** Things a few minutes older than the cursor are still looked at (GitHub's lists lag a little); `seen` keeps them from firing twice. */
export const OVERLAP_MS = 5 * MINUTE;

export const repoPath = (r: GitHubRepo): string => `repos/${r.owner}/${r.repo}`;
export const repoName = (r: GitHubRepo): string => `${r.owner}/${r.repo}`;
export const hostArgs = (r: GitHubRepo): string[] => (r.host && r.host !== 'github.com' ? ['--hostname', r.host] : []);
export const login = (u: unknown): string | undefined => (isObj(u) ? str(u.login) : undefined);
export const labelsOf = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((l) => (typeof l === 'string' ? [l] : isObj(l) && typeof l.name === 'string' ? [l.name] : [])) : []);
export const list = (v: unknown, key?: string): unknown[] => (Array.isArray(v) ? v : key && isObj(v) && Array.isArray(v[key]) ? (v[key] as unknown[]) : []);
export const objects = (v: unknown, key?: string): Record<string, unknown>[] => list(v, key).filter(isObj);
export const issueOf = (r: Record<string, unknown>) => ({ number: num(r.number), title: str(r.title) ?? '', url: str(r.html_url), author: login(r.user), labels: labelsOf(r.labels) });

const parsed = (out: string): unknown => {
  try {
    return JSON.parse(out) as unknown;
  } catch {
    throw new Error('GitHub gave an answer Beluga doesn’t understand');
  }
};

export const api = async (gh: GhRunner, repo: GitHubRepo, path: string): Promise<unknown> => parsed(await gh(['api', ...hostArgs(repo), path]));

/** The repository as a GraphQL query says it: many pull requests with their reviews or checks in one call. */
export async function graph(gh: GhRunner, repo: GitHubRepo, fields: string): Promise<Record<string, unknown>> {
  const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields}}}`;
  const answer = parsed(await gh(['api', ...hostArgs(repo), 'graphql', '-f', `owner=${repo.owner}`, '-f', `name=${repo.repo}`, '-f', `query=${query}`]));
  const data = isObj(answer) && isObj(answer.data) ? answer.data.repository : undefined;
  if (!isObj(data)) throw new Error('GitHub gave an answer Beluga doesn’t understand');
  return data;
}

/** What hardly changes (who is signed in, the default branch) is asked once an hour, not at each look. */
const KEPT_MS = 60 * MINUTE;
const answers = new WeakMap<GhRunner, Map<string, { readonly at: number; readonly value: string }>>();
async function kept(gh: GhRunner, key: string, now: number, ask: () => Promise<string | undefined>, missing: string): Promise<string> {
  const mine = answers.get(gh) ?? new Map<string, { readonly at: number; readonly value: string }>();
  answers.set(gh, mine);
  const had = mine.get(key);
  if (had && now - had.at < KEPT_MS && now >= had.at) return had.value;
  const value = await ask();
  if (!value) throw new Error(missing);
  mine.set(key, { at: now, value });
  return value;
}

/** The account gh is signed in with. */
export const signedIn = (gh: GhRunner, repo: GitHubRepo, now: number): Promise<string> => kept(gh, `user ${repo.host}`, now, async () => login(await api(gh, repo, 'user')), 'GitHub didn’t say who is signed in');
export const defaultBranch = (gh: GhRunner, repo: GitHubRepo, now: number): Promise<string> =>
  kept(gh, `branch ${repo.host} ${repoName(repo)}`, now, async () => ((r) => (isObj(r) ? str(r.default_branch) : undefined))(await api(gh, repo, repoPath(repo))), 'GitHub didn’t say which branch is the default');
