import { describe, expect, it } from 'vitest';
import { azureRepoOfUrl } from '../src/workspaces/azure.js';
import { type AzureDeps, azureListPrs, azureMergePr } from '../src/workspaces/azure-api.js';
import { azureConversation } from '../src/workspaces/azure-review.js';

const repo = azureRepoOfUrl('https://dev.azure.com/contoso/Web/_git/shop')!;
const PRS = 'https://dev.azure.com/contoso/Web/_apis/git/repositories/shop/pullrequests';

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body?: unknown;
  readonly auth?: string;
}

/** A fake Azure: answers by method and path (the first route whose key the call starts with). */
function fake(routes: Record<string, unknown | ((call: Call) => unknown)>): { deps: AzureDeps; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = { method: init?.method ?? 'GET', url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), auth: (init?.headers as Record<string, string>)?.Authorization };
    calls.push(call);
    const key = Object.keys(routes).find((k) => `${call.method} ${url}`.startsWith(k));
    if (!key) return new Response('{"message":"not found"}', { status: 404 });
    const v = routes[key];
    const body = typeof v === 'function' ? (v as (c: Call) => unknown)(call) : v;
    return new Response(JSON.stringify(body ?? {}), { status: 200 });
  }) as typeof fetch;
  return { deps: { token: async () => 'pat', fetch: fetcher, sleep: async () => undefined }, calls };
}

describe('Azure DevOps REST calls', () => {
  it('lists pull requests by branch, the open ones with their checks', async () => {
    const { deps, calls } = fake({
      [`GET ${PRS}?searchCriteria.status=all`]: { value: [{ pullRequestId: 5, status: 'active', sourceRefName: 'refs/heads/plan/x', repository: { project: { id: 'p1' } } }, { pullRequestId: 2, status: 'completed', sourceRefName: 'refs/heads/fix/y' }] },
      [`GET ${PRS}/5/statuses`]: { value: [{ state: 'succeeded', context: { name: 'lint' } }] },
      'GET https://dev.azure.com/contoso/Web/_apis/policy/evaluations': { value: [{ status: 'running', configuration: { type: { id: '0609b952-1397-4640-95ec-e00a01b2c241' } } }] },
    });
    const { prs, full } = await azureListPrs('/x', repo, 60, deps);
    expect(full).toBe(false);
    expect(prs.get('plan/x')).toMatchObject({ number: 5, state: 'OPEN', checks: 'pending' });
    expect(prs.get('fix/y')).toMatchObject({ number: 2, state: 'MERGED' });
    expect(calls[0]!.url).toContain('api-version=7.1');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from(':pat').toString('base64')}`);
    const policy = calls.find((c) => c.url.includes('/policy/'))!;
    expect(policy.url).toContain(encodeURIComponent('vstfs:///CodeReview/CodeReviewId/p1/5'));
    expect(policy.url).toContain('api-version=7.1-preview.1');
  });

  it('merges now at the checked head and waits for Completed', async () => {
    let gets = 0;
    const { deps, calls } = fake({
      [`GET ${PRS}/3`]: () => ({ pullRequestId: 3, status: ++gets > 2 ? 'completed' : 'active', lastMergeSourceCommit: { commitId: 'abc' } }),
      [`PATCH ${PRS}/3`]: {},
    });
    await azureMergePr('/x', repo, 3, { method: 'squash', matchHead: 'abc', deleteBranch: true }, deps);
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.body).toEqual({ status: 'completed', lastMergeSourceCommit: { commitId: 'abc' }, completionOptions: { mergeStrategy: 'squash', deleteSourceBranch: true, transitionWorkItems: true } });
  });

  it('won’t merge a head that moved; says a policy stopped it', async () => {
    const moved = fake({ [`GET ${PRS}/3`]: { pullRequestId: 3, status: 'active', lastMergeSourceCommit: { commitId: 'new' } } });
    await expect(azureMergePr('/x', repo, 3, { method: 'merge', matchHead: 'old' }, moved.deps)).rejects.toThrow(/head branch was modified/);
    expect(moved.calls.some((c) => c.method === 'PATCH')).toBe(false);
    const policy = fake({ [`GET ${PRS}/3`]: { pullRequestId: 3, status: 'active', mergeStatus: 'rejectedByPolicy' }, [`PATCH ${PRS}/3`]: {} });
    await expect(azureMergePr('/x', repo, 3, { method: 'merge' }, policy.deps)).rejects.toThrow(/policy/);
  });
});

describe('Azure DevOps conversation', () => {
  it('threads on lines, comments on the PR, votes; system notes left out', () => {
    const c = azureConversation(
      repo,
      3,
      [
        { id: 1, status: 'active', threadContext: { filePath: '/src/a.ts', rightFileStart: { line: 4 }, rightFileEnd: { line: 6 } }, comments: [{ id: 1, content: 'Rename this', author: { id: 'u2', displayName: 'Mia' }, publishedDate: '2026-12-01T00:00:00Z' }, { id: 2, content: 'Done', author: { id: 'me', displayName: 'Kayra' } }] },
        { id: 2, status: 'fixed', threadContext: { filePath: '/src/b.ts', leftFileStart: { line: 9 } }, comments: [{ id: 1, content: 'Old', author: { displayName: 'Mia' } }] },
        { id: 3, comments: [{ id: 1, content: 'Looks good overall', author: { displayName: 'Mia' } }] },
        { id: 4, comments: [{ id: 1, content: 'Mia voted 10', commentType: 'system' }] },
      ],
      [{ id: 'u2', displayName: 'Mia', vote: 5 }, { id: 'u3', displayName: 'Bo', vote: 0 }],
      'me',
    );
    expect(c.threads).toHaveLength(2);
    expect(c.threads[0]).toMatchObject({ id: '1', path: 'src/a.ts', line: 6, startLine: 4, resolved: false, outdated: false });
    expect(c.threads[0]!.comments[1]).toMatchObject({ id: '1:2', mine: true });
    expect(c.threads[1]).toMatchObject({ resolved: true, outdated: true, originalLine: 9 });
    expect(c.comments.map((x) => x.body)).toEqual(['Looks good overall']);
    expect(c.reviews).toEqual([expect.objectContaining({ author: 'Mia', state: 'APPROVED', body: 'Approved with suggestions' })]);
  });
});
