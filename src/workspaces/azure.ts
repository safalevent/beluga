import { configOf, remoteUrlIn } from './github.js';
import type { PrCheck, PullRequest } from '../core/work-store.js';
import { AZURE_PIPELINES } from '../core/branch-state.js';

/**
 * Azure DevOps (Azure Repos) as a git host for pull requests: which repository origin is, and what
 * its REST API says about a pull request as Beluga's own PullRequest (the shape gh's becomes). The
 * calls themselves are in azure-api.ts.
 */

/** An Azure Repos repository: its organization, project and repository, and where its web pages and API are. */
export interface AzureRepo {
  readonly org: string;
  readonly project: string;
  readonly repo: string;
  /** https://dev.azure.com/org or https://org.visualstudio.com: web pages and the REST API both live under it. */
  readonly base: string;
  /** The host git keeps its credential under (dev.azure.com, or org.visualstudio.com). */
  readonly credHost: string;
}

const dec = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const repoOf = (base: string, credHost: string, org: string, project: string, repo: string): AzureRepo | undefined => {
  const r = { org: dec(org), project: dec(project), repo: dec(repo.replace(/\.git$/, '')) };
  return r.org && r.project && r.repo ? { ...r, base, credHost } : undefined;
};

/**
 * The Azure Repos repository behind a remote's address, in each form Azure gives:
 * https://[user@]dev.azure.com/org/project/_git/repo, https://org.visualstudio.com/[DefaultCollection/]project/_git/repo,
 * git@ssh.dev.azure.com:v3/org/project/repo and org@vs-ssh.visualstudio.com:v3/org/project/repo.
 */
export function azureRepoOfUrl(url: string): AzureRepo | undefined {
  const u = url.trim().replace(/\/+$/, '');
  // SSH, scp-like or ssh://: …ssh.dev.azure.com[:/]v3/org/project/repo
  const ssh = /^(?:ssh:\/\/)?(?:[^@/\s]+@)?(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)(?::\d+)?[:/]v3\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(u);
  if (ssh) {
    const org = ssh[2]!;
    const vs = ssh[1]!.toLowerCase().startsWith('vs-ssh');
    const host = vs ? `${dec(org).toLowerCase()}.visualstudio.com` : 'dev.azure.com';
    return repoOf(vs ? `https://${host}` : `https://dev.azure.com/${org}`, host, org, ssh[3]!, ssh[4]!);
  }
  const dev = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/i.exec(u);
  if (dev) return repoOf(`https://dev.azure.com/${dev[1]!}`, 'dev.azure.com', dev[1]!, dev[2]!, dev[3]!);
  const vs = /^https?:\/\/(?:[^@/]+@)?([\w-]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/i.exec(u);
  if (vs) {
    const host = `${vs[1]!.toLowerCase()}.visualstudio.com`;
    return repoOf(`https://${host}`, host, vs[1]!, vs[2]!, vs[3]!);
  }
  return undefined;
}

/** origin's Azure Repos repository (undefined: elsewhere, or no origin). */
export function azureRepoOf(dir: string): AzureRepo | undefined {
  const config = configOf(dir);
  const url = config ? remoteUrlIn(config) : undefined;
  return url ? azureRepoOfUrl(url) : undefined;
}

const seg = encodeURIComponent;

/** The repository's own page. */
export const azureWeb = (r: AzureRepo): string => `${r.base}/${seg(r.project)}/_git/${seg(r.repo)}`;

/** A pull request's own page. */
export const azurePrUrl = (r: AzureRepo, number: number): string => `${azureWeb(r)}/pullrequest/${number}`;

/** Where to open a pull request of `branch` into `base` in the browser. */
export const azureNewPrPage = (r: AzureRepo, branch: string, base: string): string => `${azureWeb(r)}/pullrequestcreate?sourceRef=${seg(branch)}&targetRef=${seg(base)}`;

/** What Azure DevOps says about a pull request (the fields Beluga reads). */
export interface AzurePull {
  readonly pullRequestId?: number;
  readonly title?: string;
  /** active, completed or abandoned. */
  readonly status?: string;
  readonly isDraft?: boolean;
  /** notSet, queued, conflicts, succeeded, rejectedByPolicy, failure. */
  readonly mergeStatus?: string;
  readonly closedDate?: string;
  readonly sourceRefName?: string;
  readonly lastMergeSourceCommit?: { readonly commitId?: string };
  readonly autoCompleteSetBy?: { readonly id?: string };
  /** vote: 10 approved, 5 approved with suggestions, 0 none, -5 waiting for the author, -10 rejected. */
  readonly reviewers?: readonly { readonly vote?: number; readonly isRequired?: boolean }[];
  readonly repository?: { readonly project?: { readonly id?: string } };
}

/** One status posted on a pull request (by a pipeline or another service). */
export interface AzureStatus {
  readonly id?: number;
  readonly iterationId?: number;
  /** notSet, pending, succeeded, failed, error, notApplicable. */
  readonly state?: string;
  readonly description?: string;
  readonly targetUrl?: string;
  readonly context?: { readonly name?: string; readonly genre?: string };
}

/** One branch policy's evaluation on a pull request. */
export interface AzurePolicy {
  readonly evaluationId?: string;
  /** queued, running, approved, rejected, notApplicable, broken. */
  readonly status?: string;
  readonly configuration?: {
    readonly isBlocking?: boolean;
    readonly isEnabled?: boolean;
    readonly type?: { readonly id?: string; readonly displayName?: string };
    readonly settings?: { readonly displayName?: string | null };
  };
  readonly context?: { readonly buildId?: number; readonly buildDefinitionName?: string };
}

/** The Build policy's type: a pipeline that must pass (Azure's own CI on a pull request). */
export const BUILD_POLICY = '0609b952-1397-4640-95ec-e00a01b2c241';
/** The Minimum number of reviewers policy's type. */
export const REVIEWERS_POLICY = 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd';

export const isBuild = (p: AzurePolicy): boolean => p.configuration?.type?.id === BUILD_POLICY || /^build$/i.test(p.configuration?.type?.displayName ?? '');

/** Each status, the newest per name (a pipeline posts again on each push). */
function statusChecks(list: readonly AzureStatus[]): PrCheck[] {
  const newest = new Map<string, AzureStatus>();
  for (const s of list) {
    const name = [s.context?.genre, s.context?.name].filter(Boolean).join('/') || 'status';
    const had = newest.get(name);
    if (!had || (s.iterationId ?? 0) > (had.iterationId ?? 0) || ((s.iterationId ?? 0) === (had.iterationId ?? 0) && (s.id ?? 0) > (had.id ?? 0))) newest.set(name, s);
  }
  return [...newest.entries()].flatMap(([name, s]): PrCheck[] => {
    const state = (s.state ?? '').toLowerCase();
    if (state === 'notapplicable') return [];
    const done = state === 'succeeded' || state === 'failed' || state === 'error';
    return [{ name: s.context?.name || name, state: done ? 'completed' : 'in_progress', ...(done ? { conclusion: state === 'succeeded' ? 'success' : 'failure' } : {}), ...(s.targetUrl ? { url: s.targetUrl } : {}) }];
  });
}

/** Each Build policy's run as a check. */
function buildChecks(r: AzureRepo, list: readonly AzurePolicy[]): PrCheck[] {
  return list.filter((p) => isBuild(p) && p.configuration?.isEnabled !== false).flatMap((p): PrCheck[] => {
    const status = (p.status ?? '').toLowerCase();
    if (status === 'notapplicable') return [];
    const done = status === 'approved' || status === 'rejected' || status === 'broken';
    const name = p.context?.buildDefinitionName || p.configuration?.settings?.displayName || 'Build';
    const build = p.context?.buildId;
    return [{ name, workflow: AZURE_PIPELINES, state: status === 'queued' ? 'queued' : done ? 'completed' : 'in_progress', ...(done ? { conclusion: status === 'approved' ? 'success' : 'failure' } : {}), ...(build ? { url: `${r.base}/${seg(r.project)}/_build/results?buildId=${build}` } : {}) }];
  });
}

/** A blocking policy that isn't a build and hasn't passed yet (reviewers, linked work items, comments resolved…). */
const blockedBy = (list: readonly AzurePolicy[]): AzurePolicy[] =>
  list.filter((p) => !isBuild(p) && p.configuration?.isBlocking !== false && p.configuration?.isEnabled !== false && ['queued', 'running', 'rejected', 'broken'].includes((p.status ?? '').toLowerCase()));

function reviewOf(raw: AzurePull, policies: readonly AzurePolicy[]): PullRequest['review'] | undefined {
  const votes = (raw.reviewers ?? []).map((r) => r.vote ?? 0);
  if (votes.some((v) => v < 0)) return 'CHANGES_REQUESTED';
  const reviewersDue = policies.some((p) => p.configuration?.type?.id === REVIEWERS_POLICY && blockedBy([p]).length);
  const requiredDue = (raw.reviewers ?? []).some((r) => r.isRequired && (r.vote ?? 0) <= 0);
  if (reviewersDue || requiredDue) return 'REVIEW_REQUIRED';
  if (votes.some((v) => v > 0)) return 'APPROVED';
  return undefined;
}

/** Azure's pull request as Beluga's. `statuses` and `policies`: what it posted and its branch policies (none when not asked). */
export function azureToPr(r: AzureRepo, raw: AzurePull, statuses: readonly AzureStatus[] = [], policies: readonly AzurePolicy[] = []): PullRequest | undefined {
  const number = Number(raw.pullRequestId);
  if (!Number.isInteger(number) || number <= 0) return undefined;
  const status = (raw.status ?? '').toLowerCase();
  const state: PullRequest['state'] = status === 'completed' ? 'MERGED' : status === 'active' ? 'OPEN' : 'CLOSED';
  const open = state === 'OPEN';
  const runs = [...statusChecks(statuses), ...buildChecks(r, policies)];
  const failed = runs.some((c) => c.conclusion === 'failure');
  const pending = runs.some((c) => c.state !== 'completed');
  const checks: PullRequest['checks'] = !runs.length ? 'none' : failed ? 'failing' : pending ? 'pending' : 'passing';
  const review = reviewOf(raw, policies);
  const merge = (raw.mergeStatus ?? '').toLowerCase();
  const conflicts = open && merge === 'conflicts';
  const blocked = open && !conflicts && (merge === 'rejectedbypolicy' || blockedBy(policies).some((p) => p.configuration?.type?.id !== REVIEWERS_POLICY));
  const mergedAt = state === 'MERGED' && raw.closedDate ? Date.parse(raw.closedDate) : NaN;
  const head = raw.lastMergeSourceCommit?.commitId;
  return {
    number,
    url: azurePrUrl(r, number),
    state,
    title: raw.title ?? '',
    draft: Boolean(raw.isDraft),
    checks,
    ...(runs.length ? { checkRuns: runs } : {}),
    ...(review ? { review } : {}),
    ...(conflicts ? { conflicts: true } : {}),
    ...(open && raw.autoCompleteSetBy?.id ? { autoMerge: true } : {}),
    ...(open && !conflicts && merge === 'queued' ? { mergeState: 'checking' as const } : blocked ? { mergeState: 'blocked' as const } : {}),
    ...(head ? { head } : {}),
    ...(Number.isFinite(mergedAt) ? { mergedAt } : {}),
  };
}

/** The branch a pull request comes from ("refs/heads/plan/x" → "plan/x"). */
export const branchOfRef = (ref: string | undefined): string | undefined => ref?.replace(/^refs\/heads\//, '') || undefined;

/** Of a list, each branch's pull request: its open one, else the newest. */
export function azureByBranch(r: AzureRepo, list: readonly AzurePull[], extra: ReadonlyMap<number, { statuses: readonly AzureStatus[]; policies: readonly AzurePolicy[] }> = new Map()): Map<string, PullRequest> {
  const out = new Map<string, PullRequest>();
  for (const raw of list) {
    const branch = branchOfRef(raw.sourceRefName);
    const more = extra.get(Number(raw.pullRequestId));
    const pr = branch ? azureToPr(r, raw, more?.statuses, more?.policies) : undefined;
    if (!branch || !pr) continue;
    const had = out.get(branch);
    const open = (p: PullRequest): number => (p.state === 'OPEN' ? 1 : 0);
    if (!had || open(pr) > open(had) || (open(pr) === open(had) && pr.number > had.number)) out.set(branch, pr);
  }
  return out;
}

/** Beluga's merge method as Azure's completion merge strategy. */
export function mergeStrategy(method: 'merge' | 'squash' | 'rebase'): string {
  return method === 'squash' ? 'squash' : method === 'rebase' ? 'rebase' : 'noFastForward';
}

/** A token that is an Entra (Azure AD) access token, a JWT, goes as Bearer; a personal access token goes as Basic. */
export function authHeader(token: string): string {
  return /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/.test(token) ? `Bearer ${token}` : `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
}
