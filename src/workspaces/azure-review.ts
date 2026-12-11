import { type AzureRepo, azurePrUrl } from './azure.js';
import { type AzureDeps, azureSession, prsPath } from './azure-api.js';
import type { PrComment, PrConversation, PrReview, PrThread } from '../core/work-store.js';
import type { PrPost } from './pr-review.js';

/**
 * A pull request's conversation on Azure DevOps: its threads (on lines of code, or on the pull
 * request itself) and reviewers' votes, and your answers: a comment, a reply, a thread resolved
 * (Azure's "fixed") or opened again ("active").
 */

/** The longest comment Beluga posts (Azure's own limit is larger). */
const MAX_COMMENT = 60_000;

/** What Azure says about a thread (the fields Beluga reads). */
export interface AzureThread {
  readonly id?: number;
  readonly status?: string;
  readonly isDeleted?: boolean;
  readonly threadContext?: {
    readonly filePath?: string;
    readonly rightFileStart?: { readonly line?: number };
    readonly rightFileEnd?: { readonly line?: number };
    readonly leftFileStart?: { readonly line?: number };
    readonly leftFileEnd?: { readonly line?: number };
  } | null;
  readonly comments?: readonly {
    readonly id?: number;
    readonly content?: string;
    readonly commentType?: string;
    readonly isDeleted?: boolean;
    readonly publishedDate?: string;
    readonly author?: { readonly id?: string; readonly displayName?: string; readonly uniqueName?: string };
  }[];
}

export interface AzureReviewer {
  readonly id?: string;
  readonly displayName?: string;
  readonly uniqueName?: string;
  readonly vote?: number;
}

/** Thread states that read as resolved (Azure has several ways to close one). */
const RESOLVED = new Set(['fixed', 'wontfix', 'closed', 'bydesign']);

/** Azure's threads and reviewers' votes as Beluga's conversation. `me`: your Azure id (marks yours). */
export function azureConversation(r: AzureRepo, number: number, threads: readonly AzureThread[], reviewers: readonly AzureReviewer[], me = ''): PrConversation {
  const url = azurePrUrl(r, number);
  const comments: PrComment[] = [];
  const out: PrThread[] = [];
  for (const t of threads) {
    if (t.isDeleted || !t.id) continue;
    const list = (t.comments ?? []).filter((c) => !c.isDeleted && (c.commentType ?? 'text').toLowerCase() === 'text' && c.id);
    if (!list.length) continue;
    const said = list.map((c): PrComment => {
      const author = c.author?.displayName || c.author?.uniqueName || 'someone';
      return { id: `${t.id}:${c.id}`, author, body: c.content ?? '', at: Date.parse(c.publishedDate ?? '') || 0, url: `${url}?discussionId=${t.id}`, ...(me && c.author?.id === me ? { mine: true } : {}) };
    });
    const ctx = t.threadContext;
    if (!ctx?.filePath) {
      comments.push(...said);
      continue;
    }
    const end = ctx.rightFileEnd?.line ?? ctx.rightFileStart?.line;
    const start = ctx.rightFileStart?.line;
    const left = ctx.leftFileEnd?.line ?? ctx.leftFileStart?.line;
    out.push({
      id: String(t.id),
      path: ctx.filePath.replace(/^\/+/, ''),
      ...(end ? { line: end } : {}),
      ...(start && end && start !== end ? { startLine: start } : {}),
      ...(!end && left ? { originalLine: left } : {}),
      resolved: RESOLVED.has((t.status ?? '').toLowerCase()),
      // Only on the left (deleted) side: the code it was on isn't in the pull request anymore.
      outdated: !end && Boolean(left),
      comments: said,
    });
  }
  const reviews = reviewers.flatMap((v): PrReview[] => {
    const vote = v.vote ?? 0;
    if (!vote) return [];
    const author = v.displayName || v.uniqueName || 'someone';
    const state: PrReview['state'] = vote > 0 ? 'APPROVED' : 'CHANGES_REQUESTED';
    const body = vote === 5 ? 'Approved with suggestions' : vote === -5 ? 'Waiting for the author' : '';
    return [{ id: `vote:${v.id ?? author}`, author, body, at: 0, url, state, ...(me && v.id === me ? { mine: true } : {}) }];
  });
  return { number, url, comments, reviews, threads: out };
}

/** Everything said on the pull request. Throws Azure's error. */
export async function azurePrConversation(dir: string, r: AzureRepo, number: number, deps: AzureDeps = {}): Promise<PrConversation> {
  const s = await azureSession(dir, r, deps);
  const base = `${prsPath(r)}/${number}`;
  const [threads, pr, me] = await Promise.all([
    s.call<{ value?: AzureThread[] }>('GET', `${base}/threads`),
    s.call<{ reviewers?: AzureReviewer[] }>('GET', base),
    s.call<{ authenticatedUser?: { id?: string } }>('GET', '/_apis/connectionData').then((d) => d?.authenticatedUser?.id ?? '', () => ''),
  ]);
  return azureConversation(r, number, threads?.value ?? [], pr?.reviewers ?? [], me);
}

const clean = (body: string): string => {
  const text = body.trim().slice(0, MAX_COMMENT);
  if (!text) throw new Error('Nothing to post');
  return text;
};

/** Post it on Azure DevOps as you. Throws Azure's error. */
export async function azurePostOnPr(dir: string, r: AzureRepo, number: number, post: PrPost, deps: AzureDeps = {}): Promise<void> {
  const s = await azureSession(dir, r, deps);
  const threads = `${prsPath(r)}/${number}/threads`;
  if (post.kind === 'comment') {
    await s.call('POST', threads, { comments: [{ parentCommentId: 0, content: clean(post.body), commentType: 1 }], status: 1 });
    return;
  }
  const thread = Number(post.thread.split(':')[0]);
  if (!Number.isInteger(thread) || thread <= 0) throw new Error('That thread isn’t on Azure DevOps');
  if (post.kind === 'reply') {
    await s.call('POST', `${threads}/${thread}/comments`, { parentCommentId: 1, content: clean(post.body), commentType: 1 });
    return;
  }
  await s.call('PATCH', `${threads}/${thread}`, { status: post.kind === 'resolve' ? 'fixed' : 'active' });
}
