import { gitInput } from './git.js';
import { configOf, remoteUrlIn } from './github.js';
import { webOfRemote } from './forge-link.js';
import type { PrCheck, PullRequest } from '../core/work-store.js';

/**
 * Pull requests on cnb.cool (Tencent's Cloud Native Build), through its OpenAPI
 * (https://api.cnb.cool, Swagger at /swagger.json): found, listed, opened and merged as GitHub's are
 * through gh. The token is the one git already uses for cnb.cool (its credential helper, the
 * Keychain on a Mac), never kept or shown by Beluga. It needs `repo-pr:rw` to open and merge.
 */

export const CNB_HOST = 'cnb.cool';
const API = 'https://api.cnb.cool';

/** "sourceview/shopdaily" when origin is on cnb.cool (undefined: elsewhere, or no origin). */
export function cnbRepoOf(dir: string): string | undefined {
  const config = configOf(dir);
  const url = config ? remoteUrlIn(config) : undefined;
  const web = url ? webOfRemote(url) : undefined;
  if (!web) return undefined;
  const u = new URL(web);
  return u.hostname === CNB_HOST ? u.pathname.replace(/^\/+|\/+$/g, '') || undefined : undefined;
}

/** A cnb.cool pull request's own page. */
export const cnbPrUrl = (repo: string, number: number): string => `https://${CNB_HOST}/${repo}/-/pulls/${number}`;

/** What cnb.cool says about a pull request (the fields Beluga reads). */
export interface CnbPull {
  readonly number?: string | number;
  readonly title?: string;
  readonly state?: string;
  readonly is_merged?: boolean;
  readonly is_wip?: boolean;
  readonly mergeable_state?: string;
  readonly blocked_on?: string;
  readonly closed_at?: string;
  readonly head?: { readonly ref?: string; readonly sha?: string };
  readonly statuses?: unknown;
  readonly reviewers?: readonly { readonly review_state?: string }[];
}

/** Each status cnb.cool attached (grouped by category, e.g. its own CI `npc`). */
function statusesOf(raw: unknown): PrCheck[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: PrCheck[] = [];
  for (const group of Object.values(raw as Record<string, unknown>)) {
    const list = group && typeof group === 'object' && Array.isArray((group as { statuses?: unknown }).statuses) ? (group as { statuses: unknown[] }).statuses : [];
    for (const s of list) {
      const st = s as { context?: string; state?: string; target_url?: string; description?: string };
      const state = (st.state ?? '').toLowerCase();
      const done = state === 'success' || state === 'failure' || state === 'error';
      out.push({ name: st.context ?? 'check', state: done ? 'completed' : 'in_progress', ...(done ? { conclusion: state === 'success' ? 'success' : 'failure' } : {}), ...(st.target_url ? { url: st.target_url } : {}) } as PrCheck);
    }
  }
  return out;
}

/** cnb.cool's pull request as Beluga's (the same shape gh's becomes). */
export function cnbToPr(repo: string, raw: CnbPull): PullRequest | undefined {
  const number = Number(raw.number);
  if (!Number.isInteger(number) || number <= 0) return undefined;
  const state: PullRequest['state'] = raw.is_merged || raw.state === 'merged' ? 'MERGED' : raw.state === 'open' ? 'OPEN' : 'CLOSED';
  const open = state === 'OPEN';
  const runs = statusesOf(raw.statuses);
  const failed = runs.some((c) => c.conclusion === 'failure');
  const pending = runs.some((c) => c.state !== 'completed');
  const checks: PullRequest['checks'] = !runs.length ? 'none' : failed ? 'failing' : pending ? 'pending' : 'passing';
  const reviews = (raw.reviewers ?? []).map((r) => (r.review_state ?? '').toLowerCase());
  const review: PullRequest['review'] | undefined = reviews.includes('changes_requested') ? 'CHANGES_REQUESTED' : reviews.includes('approved') ? 'APPROVED' : raw.blocked_on === 'waiting_review' ? 'REVIEW_REQUIRED' : undefined;
  const conflicts = open && (raw.mergeable_state === 'conflict' || raw.blocked_on === 'code_conflict');
  const mergedAt = state === 'MERGED' && raw.closed_at ? Date.parse(raw.closed_at) : NaN;
  return {
    number,
    url: cnbPrUrl(repo, number),
    state,
    title: raw.title ?? '',
    draft: Boolean(raw.is_wip),
    checks,
    ...(runs.length ? { checkRuns: runs } : {}),
    ...(review ? { review } : {}),
    ...(conflicts ? { conflicts: true } : {}),
    ...(open && !conflicts && raw.mergeable_state === 'checking' ? { mergeState: 'checking' as const } : {}),
    ...(open && !conflicts && raw.blocked_on && raw.blocked_on !== 'waiting_review' && raw.mergeable_state !== 'checking' ? { mergeState: 'blocked' as const } : {}),
    ...(raw.head?.sha ? { head: raw.head.sha } : {}),
    ...(Number.isFinite(mergedAt) ? { mergedAt } : {}),
  };
}

/** Of a list, each branch's pull request: its open one, else the newest. */
export function cnbByBranch(repo: string, list: readonly CnbPull[]): Map<string, PullRequest> {
  const out = new Map<string, PullRequest>();
  for (const raw of list) {
    const branch = raw.head?.ref?.replace(/^refs\/heads\//, '');
    const pr = branch ? cnbToPr(repo, raw) : undefined;
    if (!branch || !pr) continue;
    const had = out.get(branch);
    const open = (p: PullRequest): number => (p.state === 'OPEN' ? 1 : 0);
    if (!had || open(pr) > open(had) || (open(pr) === open(had) && pr.number > had.number)) out.set(branch, pr);
  }
  return out;
}

/** The token git uses for cnb.cool (its credential helper), asked fresh each time and never kept. */
async function token(dir: string): Promise<string> {
  const out = await gitInput(dir, ['credential', 'fill'], `protocol=https\nhost=${CNB_HOST}\n\n`, 15_000).catch(() => '');
  const t = /^password=(.+)$/m.exec(out)?.[1]?.trim();
  if (!t) throw new Error('No cnb.cool token for git on this computer: push to cnb.cool once (user cnb, an access token with repo-pr:rw as the password), then try again');
  return t;
}

/** One call to cnb.cool's OpenAPI → its JSON. Throws cnb.cool's own words. */
async function call<T>(dir: string, method: string, path: string, body?: unknown, fetcher: typeof fetch = fetch): Promise<T> {
  const res = await fetcher(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(dir)}`, Accept: 'application/vnd.cnb.api+json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let why = text.slice(0, 300);
    try {
      const j = JSON.parse(text) as { errmsg?: string; message?: string };
      why = j.errmsg ?? j.message ?? why;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 || res.status === 403) throw new Error(`cnb.cool said no (${res.status}): ${why || 'the token can’t do this'}. Its token needs repo-pr:rw`);
    throw new Error(`cnb.cool said no (${res.status}): ${why || 'no reason given'}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

const enc = (repo: string): string => repo.split('/').map(encodeURIComponent).join('/');

/** The repository's recent pull requests (any state), by branch. */
export async function cnbListPrs(dir: string, repo: string, pageSize = 60): Promise<{ prs: Map<string, PullRequest>; full: boolean }> {
  const list = await call<CnbPull[]>(dir, 'GET', `/${enc(repo)}/-/pulls?state=all&page_size=${pageSize}&order_by=-updated_at`);
  const arr = Array.isArray(list) ? list : [];
  return { prs: cnbByBranch(repo, arr), full: arr.length >= pageSize };
}

/** A branch's pull request (its open one, else its newest), with its statuses and reviews. */
export async function cnbFindPr(dir: string, repo: string, branch: string): Promise<PullRequest | undefined> {
  const { prs } = await cnbListPrs(dir, repo);
  const found = prs.get(branch);
  if (!found) return undefined;
  const full = await call<CnbPull>(dir, 'GET', `/${enc(repo)}/-/pulls/${found.number}`).catch(() => undefined);
  return (full && cnbToPr(repo, full)) ?? found;
}

/** Open a pull request of `head` into `base` (the branch already pushed). */
export async function cnbCreatePr(dir: string, repo: string, pr: { readonly base: string; readonly head: string; readonly title: string; readonly body: string }): Promise<PullRequest> {
  const made = await call<CnbPull>(dir, 'POST', `/${enc(repo)}/-/pulls`, { base: pr.base, head: pr.head, title: pr.title, body: pr.body });
  const out = made && cnbToPr(repo, made);
  if (!out) throw new Error('cnb.cool didn’t show the new pull request');
  return out;
}

/** Merge it now (cnb.cool has no "once checks pass"). `force`: past its rules (the repository's owner or an admin). */
export async function cnbMergePr(dir: string, repo: string, number: number, opts: { readonly method: 'merge' | 'squash' | 'rebase'; readonly force?: boolean }): Promise<void> {
  const res = await call<{ merged?: boolean; message?: string }>(dir, 'PUT', `/${enc(repo)}/-/pulls/${number}/merge`, { merge_style: opts.method, ...(opts.force ? { force: true } : {}) });
  if (res && res.merged === false) throw new Error(`cnb.cool didn’t merge it: ${res.message ?? 'no reason given'}`);
}
