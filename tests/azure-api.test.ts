import { describe, expect, it } from 'vitest';
import { azureRepoOfUrl } from '../src/workspaces/azure.js';
import { type AzureDeps, azureCreatePr, azureDisableAutoComplete, azureFindPr, azureListPrs, azureMarkReady, azureMergePr, azureRequeueFailed, azureWhy } from '../src/workspaces/azure-api.js';
import { azureConversation, azurePostOnPr } from '../src/workspaces/azure-review.js';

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

  it('finds a branch’s pull request: its open one first', async () => {
    const { deps, calls } = fake({
      [`GET ${PRS}?`]: { value: [{ pullRequestId: 9, status: 'abandoned', sourceRefName: 'refs/heads/a' }, { pullRequestId: 4, status: 'active', sourceRefName: 'refs/heads/a' }] },
    });
    expect((await azureFindPr('/x', repo, 'a', deps))?.number).toBe(4);
    expect(calls[0]!.url).toContain(`searchCriteria.sourceRefName=${encodeURIComponent('refs/heads/a')}`);
    const none = fake({ [`GET ${PRS}?`]: { value: [] } });
    expect(await azureFindPr('/x', repo, 'a', none.deps)).toBeUndefined();
  });

  it('opens one as a draft, from branch to base', async () => {
    const { deps, calls } = fake({ [`POST ${PRS}`]: (c: Call) => ({ pullRequestId: 11, status: 'active', isDraft: (c.body as { isDraft?: boolean }).isDraft }) });
    const pr = await azureCreatePr('/x', repo, { base: 'origin/main', head: 'plan/x', title: 'T', body: 'b'.repeat(5000), draft: true }, deps);
    expect(pr).toMatchObject({ number: 11, draft: true });
    expect(calls[0]!.body).toMatchObject({ sourceRefName: 'refs/heads/plan/x', targetRefName: 'refs/heads/main', title: 'T', isDraft: true });
    expect((calls[0]!.body as { description: string }).description).toHaveLength(4000);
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

  it('bypasses policies for Merge Now, Skipping Checks', async () => {
    const { deps, calls } = fake({ [`GET ${PRS}/3`]: { pullRequestId: 3, status: 'completed', lastMergeSourceCommit: { commitId: 'abc' } }, [`PATCH ${PRS}/3`]: {} });
    await azureMergePr('/x', repo, 3, { method: 'merge', admin: true }, deps);
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ completionOptions: { mergeStrategy: 'noFastForward', bypassPolicy: true } });
  });

  it('auto-complete in your name, and off again', async () => {
    const { deps, calls } = fake({ 'GET https://dev.azure.com/contoso/_apis/connectionData': { authenticatedUser: { id: 'me-1' } }, [`PATCH ${PRS}/3`]: {} });
    await azureMergePr('/x', repo, 3, { method: 'merge', auto: true }, deps);
    expect(calls.at(-1)!.body).toMatchObject({ autoCompleteSetBy: { id: 'me-1' }, completionOptions: { mergeStrategy: 'noFastForward' } });
    await azureDisableAutoComplete('/x', repo, 3, deps);
    expect(calls.at(-1)!.body).toEqual({ autoCompleteSetBy: { id: '00000000-0000-0000-0000-000000000000' } });
    await azureMarkReady('/x', repo, 3, deps);
    expect(calls.at(-1)!.body).toEqual({ isDraft: false });
  });

  it('queues failed build policies again', async () => {
    const { deps, calls } = fake({
      [`GET ${PRS}/3/statuses`]: { value: [] },
      [`GET ${PRS}/3`]: { pullRequestId: 3, status: 'active', repository: { project: { id: 'p1' } } },
      'GET https://dev.azure.com/contoso/Web/_apis/policy/evaluations': {
        value: [
          { evaluationId: 'e1', status: 'rejected', configuration: { type: { id: '0609b952-1397-4640-95ec-e00a01b2c241' } } },
          { evaluationId: 'e2', status: 'approved', configuration: { type: { id: '0609b952-1397-4640-95ec-e00a01b2c241' } } },
          { evaluationId: 'e3', status: 'rejected', configuration: { type: { id: 'reviewers' } } },
        ],
      },
      'PATCH https://dev.azure.com/contoso/Web/_apis/policy/evaluations/e1': {},
    });
    expect(await azureRequeueFailed('/x', repo, 3, deps)).toBe(1);
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.url.split('?')[0])).toEqual(['https://dev.azure.com/contoso/Web/_apis/policy/evaluations/e1']);
  });

  it('says what went wrong in words explainMergeError reads', async () => {
    expect(azureWhy(400, '{"message":"TF401181: The pull request cannot be completed"}')).toMatch(/^Azure DevOps said no: base branch policy/);
    expect(azureWhy(403, 'nope')).toMatch(/permission denied/);
    const { deps } = fake({});
    await expect(azureFindPr('/x', repo, 'a', deps)).rejects.toThrow(/Azure DevOps said no \(404\): not found/);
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

  it('posts a comment, a reply, resolve and open again', async () => {
    const T = `${PRS}/3/threads`;
    const { deps, calls } = fake({ [`POST ${T}`]: {}, [`PATCH ${T}`]: {} });
    await azurePostOnPr('/x', repo, 3, { kind: 'comment', body: ' Hi ' }, deps);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { comments: [{ parentCommentId: 0, content: 'Hi', commentType: 1 }], status: 1 } });
    await azurePostOnPr('/x', repo, 3, { kind: 'reply', thread: '7', body: 'ok' }, deps);
    expect(calls.at(-1)!.url).toContain(`${T}/7/comments`);
    await azurePostOnPr('/x', repo, 3, { kind: 'resolve', thread: '7' }, deps);
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { status: 'fixed' } });
    await azurePostOnPr('/x', repo, 3, { kind: 'unresolve', thread: '7' }, deps);
    expect(calls.at(-1)!.body).toEqual({ status: 'active' });
    await expect(azurePostOnPr('/x', repo, 3, { kind: 'comment', body: '  ' }, deps)).rejects.toThrow(/Nothing to post/);
  });
});
