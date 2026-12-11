import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cnbByBranch, cnbRepoOf, cnbToPr } from '../src/workspaces/cnb.js';

describe('cnb.cool pull requests', () => {
  it('a project whose origin is on cnb.cool, and one that isn’t', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cnb-'));
    try {
      mkdirSync(path.join(dir, '.git'));
      writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = https://cnb.cool/sourceview/shopdaily.git\n');
      expect(cnbRepoOf(dir)).toBe('sourceview/shopdaily');
      writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/api.git\n');
      expect(cnbRepoOf(dir)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads as Beluga’s pull request: open, merged, conflicts, checks, reviews', () => {
    const repo = 'sourceview/shopdaily';
    const open = cnbToPr(repo, { number: '7', state: 'open', title: 'Plan', mergeable_state: 'conflict', head: { ref: 'refs/heads/plan/x', sha: 'abc' }, statuses: { npc: { statuses: [{ context: 'build', state: 'failure' }] } }, reviewers: [{ review_state: 'approved' }] });
    expect(open).toMatchObject({ number: 7, state: 'OPEN', url: 'https://cnb.cool/sourceview/shopdaily/-/pulls/7', conflicts: true, checks: 'failing', review: 'APPROVED', head: 'abc' });
    expect(cnbToPr(repo, { number: '8', state: 'open', blocked_on: 'status_check', statuses: { npc: { statuses: [{ context: 'build', state: 'pending' }] } } })).toMatchObject({ checks: 'pending', mergeState: 'blocked' });
    expect(cnbToPr(repo, { number: '4', state: 'closed', is_merged: true, closed_at: '2026-12-03T15:37:20Z' })).toMatchObject({ state: 'MERGED', checks: 'none', mergedAt: Date.parse('2026-12-03T15:37:20Z') });
    expect(cnbToPr(repo, { number: 'x' })).toBeUndefined();
  });

  it('by branch: its open pull request, else its newest', () => {
    const prs = cnbByBranch('a/b', [
      { number: '3', state: 'closed', head: { ref: 'refs/heads/plan/x' } },
      { number: '5', state: 'open', head: { ref: 'refs/heads/plan/x' } },
      { number: '6', state: 'closed', head: { ref: 'refs/heads/plan/x' } },
      { number: '2', state: 'closed', head: { ref: 'refs/heads/fix/y' } },
    ]);
    expect(prs.get('plan/x')?.number).toBe(5);
    expect(prs.get('fix/y')?.number).toBe(2);
  });
});
