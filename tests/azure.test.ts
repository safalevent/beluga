import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILD_POLICY, REVIEWERS_POLICY, authHeader, azureByBranch, azureNewPrPage, azurePrUrl, azureRepoOf, azureRepoOfUrl, azureToPr, mergeStrategy } from '../src/workspaces/azure.js';
import { mergeRequestPage } from '../src/workspaces/forge-link.js';
import { explainMergeError } from '../src/workspaces/pr.js';
import { prsWithoutGh } from '../src/core/branch-state.js';

const repo = azureRepoOfUrl('https://dev.azure.com/contoso/Web%20Apps/_git/shop')!;

describe('Azure DevOps remotes', () => {
  it('reads every form Azure gives as one repository', () => {
    const want = { org: 'contoso', project: 'Web Apps', repo: 'shop', base: 'https://dev.azure.com/contoso', credHost: 'dev.azure.com' };
    expect(azureRepoOfUrl('https://dev.azure.com/contoso/Web%20Apps/_git/shop')).toEqual(want);
    expect(azureRepoOfUrl('https://contoso@dev.azure.com/contoso/Web%20Apps/_git/shop')).toEqual(want);
    expect(azureRepoOfUrl('git@ssh.dev.azure.com:v3/contoso/Web%20Apps/shop')).toEqual(want);
    expect(azureRepoOfUrl('ssh://git@ssh.dev.azure.com/v3/contoso/Web%20Apps/shop')).toEqual(want);
    const vs = { org: 'contoso', project: 'Web', repo: 'shop', base: 'https://contoso.visualstudio.com', credHost: 'contoso.visualstudio.com' };
    expect(azureRepoOfUrl('https://contoso.visualstudio.com/Web/_git/shop')).toEqual(vs);
    expect(azureRepoOfUrl('https://contoso.visualstudio.com/DefaultCollection/Web/_git/shop')).toEqual(vs);
    expect(azureRepoOfUrl('contoso@vs-ssh.visualstudio.com:v3/contoso/Web/shop')).toEqual(vs);
  });

  it('isn’t fooled by other hosts', () => {
    expect(azureRepoOfUrl('git@github.com:acme/api.git')).toBeUndefined();
    expect(azureRepoOfUrl('https://gitlab.com/acme/api.git')).toBeUndefined();
    expect(azureRepoOfUrl('https://dev.azure.com/contoso/_apis/projects')).toBeUndefined();
  });

  it('reads origin from the git config', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'azure-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@ssh.dev.azure.com:v3/contoso/Web/shop\n');
      expect(azureRepoOf(dir)?.repo).toBe('shop');
      writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/api.git\n');
      expect(azureRepoOf(dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pages: a pull request, and where a new one opens (also from an SSH origin)', () => {
    expect(azurePrUrl(repo, 7)).toBe('https://dev.azure.com/contoso/Web%20Apps/_git/shop/pullrequest/7');
    expect(azureNewPrPage(repo, 'plan/x', 'main')).toBe('https://dev.azure.com/contoso/Web%20Apps/_git/shop/pullrequestcreate?sourceRef=plan%2Fx&targetRef=main');
    expect(mergeRequestPage('git@ssh.dev.azure.com:v3/contoso/Web%20Apps/shop', 'plan/x', 'main')).toBe(azureNewPrPage(repo, 'plan/x', 'main'));
  });
});

describe('Azure DevOps pull requests as Beluga’s', () => {
  it('open with conflicts, failing build, approved', () => {
    const pr = azureToPr(
      repo,
      { pullRequestId: 7, title: 'Plan', status: 'active', mergeStatus: 'conflicts', lastMergeSourceCommit: { commitId: 'abc' }, reviewers: [{ vote: 10 }] },
      [],
      [{ status: 'rejected', configuration: { isBlocking: true, type: { id: BUILD_POLICY, displayName: 'Build' } }, context: { buildId: 42, buildDefinitionName: 'CI' } }],
    );
    expect(pr).toMatchObject({ number: 7, state: 'OPEN', url: azurePrUrl(repo, 7), conflicts: true, checks: 'failing', review: 'APPROVED', head: 'abc' });
    expect(pr?.checkRuns?.[0]).toMatchObject({ name: 'CI', workflow: 'Azure Pipelines', conclusion: 'failure', url: 'https://dev.azure.com/contoso/Web%20Apps/_build/results?buildId=42' });
  });

  it('statuses: the newest per name, pending until done', () => {
    const pr = azureToPr(repo, { pullRequestId: 8, status: 'active' }, [
      { id: 1, iterationId: 1, state: 'failed', context: { genre: 'ci', name: 'lint' } },
      { id: 2, iterationId: 2, state: 'pending', context: { genre: 'ci', name: 'lint' } },
      { id: 3, iterationId: 2, state: 'notApplicable', context: { name: 'other' } },
    ]);
    expect(pr).toMatchObject({ checks: 'pending' });
    expect(pr?.checkRuns).toHaveLength(1);
  });

  it('reviews, blocked by policy, auto-complete, draft', () => {
    expect(azureToPr(repo, { pullRequestId: 1, status: 'active', reviewers: [{ vote: 10 }, { vote: -5 }] })?.review).toBe('CHANGES_REQUESTED');
    expect(azureToPr(repo, { pullRequestId: 1, status: 'active', reviewers: [{ vote: 0, isRequired: true }] })?.review).toBe('REVIEW_REQUIRED');
    const reviewersDue = azureToPr(repo, { pullRequestId: 1, status: 'active' }, [], [{ status: 'running', configuration: { isBlocking: true, type: { id: REVIEWERS_POLICY } } }]);
    expect(reviewersDue).toMatchObject({ review: 'REVIEW_REQUIRED' });
    expect(reviewersDue?.mergeState).toBeUndefined();
    const workItems = azureToPr(repo, { pullRequestId: 1, status: 'active', isDraft: true, autoCompleteSetBy: { id: 'me' } }, [], [{ status: 'rejected', configuration: { isBlocking: true, type: { id: 'work-items' } } }]);
    expect(workItems).toMatchObject({ mergeState: 'blocked', autoMerge: true, draft: true });
    expect(azureToPr(repo, { pullRequestId: 1, status: 'active', mergeStatus: 'queued' })?.mergeState).toBe('checking');
  });

  it('merged, abandoned, nonsense', () => {
    expect(azureToPr(repo, { pullRequestId: 4, status: 'completed', closedDate: '2026-12-03T15:37:20Z' })).toMatchObject({ state: 'MERGED', checks: 'none', mergedAt: Date.parse('2026-12-03T15:37:20Z') });
    expect(azureToPr(repo, { pullRequestId: 5, status: 'abandoned' })?.state).toBe('CLOSED');
    expect(azureToPr(repo, {})).toBeUndefined();
  });

  it('by branch: its open pull request, else its newest', () => {
    const prs = azureByBranch(repo, [
      { pullRequestId: 3, status: 'completed', sourceRefName: 'refs/heads/plan/x' },
      { pullRequestId: 5, status: 'active', sourceRefName: 'refs/heads/plan/x' },
      { pullRequestId: 6, status: 'abandoned', sourceRefName: 'refs/heads/plan/x' },
      { pullRequestId: 2, status: 'abandoned', sourceRefName: 'refs/heads/fix/y' },
    ]);
    expect(prs.get('plan/x')?.number).toBe(5);
    expect(prs.get('fix/y')?.number).toBe(2);
  });

  it('merge strategy and auth header', () => {
    expect(mergeStrategy('merge')).toBe('noFastForward');
    expect(mergeStrategy('squash')).toBe('squash');
    expect(mergeStrategy('rebase')).toBe('rebase');
    expect(authHeader('pat123')).toBe(`Basic ${Buffer.from(':pat123').toString('base64')}`);
    expect(authHeader('eyJhbGciOi.eyJzdWIi.c2ln')).toBe('Bearer eyJhbGciOi.eyJzdWIi.c2ln');
  });

  it('merge errors name Azure DevOps, with the same reasons', () => {
    expect(explainMergeError('Azure DevOps said no: merge conflict. TF401179')).toMatchObject({ reason: 'conflicts' });
    expect(explainMergeError('Azure DevOps said no: base branch policy not met. TF401181')).toMatchObject({ reason: 'blocked' });
    const other = explainMergeError('Azure DevOps said no (500): boom');
    expect(other.message).toContain('Azure DevOps didn’t merge it');
    expect(other.message).not.toContain('GitHub');
  });

  it('projects on Azure DevOps or cnb.cool need no gh', () => {
    expect(prsWithoutGh({ azure: true })).toBe(true);
    expect(prsWithoutGh({ cnb: true })).toBe(true);
    expect(prsWithoutGh({})).toBe(false);
    expect(prsWithoutGh(undefined)).toBe(false);
  });
});
