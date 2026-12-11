import { gitInput } from './git.js';
import { type AzurePolicy, type AzurePull, type AzureRepo, type AzureStatus, authHeader, azureByBranch, azureToPr, isBuild, mergeStrategy } from './azure.js';
import type { PullRequest } from '../core/work-store.js';

/**
 * Pull requests on Azure DevOps through its REST API (api-version 7.1): found, listed, opened,
 * merged (now, or by Azure's auto-complete once its policies pass), marked ready, and its checks run
 * again. The token is the one git already uses for the repository (Git Credential Manager, the
 * Keychain on a Mac), or AZURE_DEVOPS_EXT_PAT as the az CLI reads it: asked fresh for each action,
 * never kept or shown by Beluga. A personal access token needs Code (Read & Write) for pull requests,
 * and Build (Read & Execute) to run checks again.
 */

const API_VERSION = '7.1';
/** Azure leaves a pull request's description at this many characters. */
const MAX_DESCRIPTION = 4000;
/** How long a merge is waited on to show Completed (Azure merges in the background). */
const COMPLETE_WAIT_MS = 10_000;
const NOBODY = '00000000-0000-0000-0000-000000000000';

/** How Beluga reaches Azure: the token getter and fetch (injected in tests). */
export interface AzureDeps {
  readonly token?: (dir: string, r: AzureRepo) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The token for the repository: AZURE_DEVOPS_EXT_PAT, else the one git's credential helper gives for it. */
export async function azureToken(dir: string, r: AzureRepo): Promise<string> {
  const env = process.env.AZURE_DEVOPS_EXT_PAT?.trim();
  if (env) return env;
  const path = r.credHost === 'dev.azure.com' ? `${r.org}/${r.project}/_git/${r.repo}` : `${r.project}/_git/${r.repo}`;
  const out = await gitInput(dir, ['credential', 'fill'], `protocol=https\nhost=${r.credHost}\npath=${path}\n\n`, 15_000).catch(() => '');
  const t = /^password=(.+)$/m.exec(out)?.[1]?.trim();
  if (!t) throw new Error(`No Azure DevOps sign-in for git on this computer: push to ${r.credHost} over HTTPS once (Git Credential Manager signs you in), or set AZURE_DEVOPS_EXT_PAT to a personal access token with Code (Read & Write)`);
  return t;
}

/** One session with Azure for one action: the token is asked once. */
export interface AzureSession {
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
}

/** Azure's error words, tagged so explainMergeError can tell what they mean. */
export function azureWhy(status: number, text: string): string {
  let why = text.slice(0, 300);
  try {
    const j = JSON.parse(text) as { message?: string };
    why = j.message ?? why;
  } catch {
    /* not JSON */
  }
  why = why.trim() || 'no reason given';
  if (status === 401) return `Azure DevOps said no (401): the sign-in git has for it expired or can’t use the API. ${why}`;
  if (status === 403) return `Azure DevOps said no (403), permission denied: ${why}`;
  if (/TF401181|polic(y|ies)/i.test(why)) return `Azure DevOps said no: base branch policy not met. ${why}`;
  if (/TF401179|conflict/i.test(why)) return `Azure DevOps said no: merge conflict. ${why}`;
  return `Azure DevOps said no (${status}): ${why}`;
}

export async function azureSession(dir: string, r: AzureRepo, deps: AzureDeps = {}): Promise<AzureSession> {
  const token = await (deps.token ?? azureToken)(dir, r);
  const fetcher = deps.fetch ?? fetch;
  return {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const url = `${r.base}${path}${path.includes('?') ? '&' : '?'}api-version=${path.includes('/policy/') || path.includes('/connectionData') ? `${API_VERSION}-preview.1` : API_VERSION}`;
      const res = await fetcher(url, {
        method,
        headers: { Authorization: authHeader(token), Accept: 'application/json', 'X-TFS-FedAuthRedirect': 'Suppress', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(azureWhy(res.status, text));
      // A sign-in page instead of JSON: the token wasn't taken.
      if (/^\s*</.test(text)) throw new Error(azureWhy(401, 'Azure DevOps answered with a sign-in page'));
      return (text ? JSON.parse(text) : undefined) as T;
    },
  };
}

const seg = encodeURIComponent;
export const prsPath = (r: AzureRepo): string => `/${seg(r.project)}/_apis/git/repositories/${seg(r.repo)}/pullrequests`;

/** Its statuses and branch policies, for its checks and what blocks it. Empty when Azure won't say (a token without Build read). */
async function extrasOf(s: AzureSession, r: AzureRepo, raw: AzurePull): Promise<{ statuses: AzureStatus[]; policies: AzurePolicy[] }> {
  const id = raw.pullRequestId;
  const projectId = raw.repository?.project?.id;
  const [statuses, policies] = await Promise.all([
    s.call<{ value?: AzureStatus[] }>('GET', `${prsPath(r)}/${id}/statuses`).then((v) => v?.value ?? [], () => []),
    projectId ? s.call<{ value?: AzurePolicy[] }>('GET', `/${seg(r.project)}/_apis/policy/evaluations?artifactId=${seg(`vstfs:///CodeReview/CodeReviewId/${projectId}/${id}`)}`).then((v) => v?.value ?? [], () => []) : Promise.resolve([]),
  ]);
  return { statuses, policies };
}

/** The repository's recent pull requests (any state), by branch; the open ones with their checks. */
export async function azureListPrs(dir: string, r: AzureRepo, pageSize = 60, deps: AzureDeps = {}): Promise<{ prs: Map<string, PullRequest>; full: boolean }> {
  const s = await azureSession(dir, r, deps);
  const got = await s.call<{ value?: AzurePull[] }>('GET', `${prsPath(r)}?searchCriteria.status=all&$top=${pageSize}`);
  const list = Array.isArray(got?.value) ? got.value : [];
  const open = list.filter((p) => (p.status ?? '').toLowerCase() === 'active');
  const extra = new Map(await Promise.all(open.map(async (p) => [Number(p.pullRequestId), await extrasOf(s, r, p)] as const)));
  return { prs: azureByBranch(r, list, extra), full: list.length >= pageSize };
}

/** A branch's pull request (its open one, else its newest), with its checks and reviews. */
export async function azureFindPr(dir: string, r: AzureRepo, branch: string, deps: AzureDeps = {}): Promise<PullRequest | undefined> {
  const s = await azureSession(dir, r, deps);
  const got = await s.call<{ value?: AzurePull[] }>('GET', `${prsPath(r)}?searchCriteria.status=all&searchCriteria.sourceRefName=${seg(`refs/heads/${branch}`)}&$top=20`);
  const list = Array.isArray(got?.value) ? got.value : [];
  const raw = [...list].sort((a, b) => Number((b.status ?? '') === 'active') - Number((a.status ?? '') === 'active') || (b.pullRequestId ?? 0) - (a.pullRequestId ?? 0))[0];
  if (!raw) return undefined;
  const { statuses, policies } = (raw.status ?? '') === 'active' ? await extrasOf(s, r, raw) : { statuses: [], policies: [] };
  return azureToPr(r, raw, statuses, policies);
}

/** Open a pull request of `head` into `base` (the branch already pushed). */
export async function azureCreatePr(dir: string, r: AzureRepo, pr: { readonly base: string; readonly head: string; readonly title: string; readonly body: string; readonly draft?: boolean }, deps: AzureDeps = {}): Promise<PullRequest> {
  const s = await azureSession(dir, r, deps);
  const ref = (b: string): string => `refs/heads/${b.replace(/^origin\//, '').replace(/^refs\/heads\//, '')}`;
  const made = await s.call<AzurePull>('POST', prsPath(r), { sourceRefName: ref(pr.head), targetRefName: ref(pr.base), title: pr.title.slice(0, 400), description: pr.body.slice(0, MAX_DESCRIPTION), ...(pr.draft ? { isDraft: true } : {}) });
  const out = made && azureToPr(r, made);
  if (!out) throw new Error('Azure DevOps didn’t show the new pull request');
  return out;
}

/** Who the token signs in as (Azure's id for you): auto-complete is set in your name. */
async function meOf(s: AzureSession): Promise<string> {
  const data = await s.call<{ authenticatedUser?: { id?: string } }>('GET', '/_apis/connectionData');
  const id = data?.authenticatedUser?.id;
  if (!id || id === NOBODY) throw new Error('Azure DevOps didn’t say who you are, so auto-complete can’t be set');
  return id;
}

export interface AzureMergeOptions {
  readonly method: 'merge' | 'squash' | 'rebase';
  /** Azure's auto-complete: it merges once its policies pass. */
  readonly auto?: boolean;
  /** Past its branch policies (bypass: needs that permission on the repository). */
  readonly admin?: boolean;
  /** Merge only this head (what was checked here). */
  readonly matchHead?: string;
  readonly deleteBranch?: boolean;
}

/** Merge it now, or set auto-complete (`auto`). Waits a moment for Azure to finish a merge now. */
export async function azureMergePr(dir: string, r: AzureRepo, number: number, opts: AzureMergeOptions, deps: AzureDeps = {}): Promise<void> {
  const s = await azureSession(dir, r, deps);
  const path = `${prsPath(r)}/${number}`;
  const completionOptions = { mergeStrategy: mergeStrategy(opts.method), deleteSourceBranch: Boolean(opts.deleteBranch), transitionWorkItems: true, ...(opts.admin ? { bypassPolicy: true, bypassReason: 'Merged from Beluga past its checks' } : {}) };
  if (opts.auto) {
    await s.call('PATCH', path, { autoCompleteSetBy: { id: await meOf(s) }, completionOptions });
    return;
  }
  const now = await s.call<AzurePull>('GET', path);
  const head = now?.lastMergeSourceCommit?.commitId;
  if (opts.matchHead && head && head !== opts.matchHead) throw new Error('The pull request’s head branch was modified on Azure DevOps since Beluga looked, so nothing merged');
  await s.call('PATCH', path, { status: 'completed', lastMergeSourceCommit: { commitId: opts.matchHead ?? head }, completionOptions });
  // Azure merges in the background: wait a little so it shows Merged, else it reads as queued.
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  for (let waited = 0; waited < COMPLETE_WAIT_MS; waited += 1000) {
    const got = await s.call<AzurePull>('GET', path).catch(() => undefined);
    const st = (got?.status ?? '').toLowerCase();
    if (st === 'completed') return;
    const merge = (got?.mergeStatus ?? '').toLowerCase();
    if (merge === 'conflicts') throw new Error('Azure DevOps said no: merge conflict. The branch conflicts with its target');
    if (merge === 'rejectedbypolicy') throw new Error('Azure DevOps said no: base branch policy not met');
    if (merge === 'failure') throw new Error('Azure DevOps couldn’t merge it (merge failure)');
    await sleep(1000);
  }
}

/** Turn off auto-complete on a pull request. */
export async function azureDisableAutoComplete(dir: string, r: AzureRepo, number: number, deps: AzureDeps = {}): Promise<void> {
  const s = await azureSession(dir, r, deps);
  await s.call('PATCH', `${prsPath(r)}/${number}`, { autoCompleteSetBy: { id: NOBODY } });
}

/** Mark a draft ready for review. */
export async function azureMarkReady(dir: string, r: AzureRepo, number: number, deps: AzureDeps = {}): Promise<void> {
  const s = await azureSession(dir, r, deps);
  await s.call('PATCH', `${prsPath(r)}/${number}`, { isDraft: false });
}

/** Run a pull request's failed (or broken) Build policies again → how many were queued. */
export async function azureRequeueFailed(dir: string, r: AzureRepo, number: number, deps: AzureDeps = {}): Promise<number> {
  const s = await azureSession(dir, r, deps);
  const raw = await s.call<AzurePull>('GET', `${prsPath(r)}/${number}`);
  const { policies } = await extrasOf(s, r, raw);
  const failed = policies.filter((p) => p.evaluationId && ['rejected', 'broken'].includes((p.status ?? '').toLowerCase()) && isBuild(p));
  for (const p of failed) await s.call('PATCH', `/${seg(r.project)}/_apis/policy/evaluations/${seg(p.evaluationId!)}`);
  return failed.length;
}

/** The branches a pull request goes from and into ("plan/x", "main"). */
export async function azurePrBranches(dir: string, r: AzureRepo, number: number, deps: AzureDeps = {}): Promise<{ head: string; base: string }> {
  const s = await azureSession(dir, r, deps);
  const raw = await s.call<AzurePull & { targetRefName?: string }>('GET', `${prsPath(r)}/${number}`);
  const head = raw?.sourceRefName?.replace(/^refs\/heads\//, '');
  const base = raw?.targetRefName?.replace(/^refs\/heads\//, '');
  if (!head || !base) throw new Error('Azure DevOps didn’t say which branches the pull request is between');
  return { head, base };
}
