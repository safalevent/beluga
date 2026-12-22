import { describe, expect, it } from 'vitest';
import { cnbToPr } from '../src/workspaces/cnb.js';

describe('cnb.cool pull requests', () => {
  it('reads as Beluga’s pull request: open, merged, conflicts, checks, reviews', () => {
    const repo = 'sourceview/shopdaily';
    const open = cnbToPr(repo, { number: '7', state: 'open', title: 'Plan', mergeable_state: 'conflict', head: { ref: 'refs/heads/plan/x', sha: 'abc' }, statuses: { npc: { statuses: [{ context: 'build', state: 'failure' }] } }, reviewers: [{ review_state: 'approved' }] });
    expect(open).toMatchObject({ number: 7, state: 'OPEN', url: 'https://cnb.cool/sourceview/shopdaily/-/pulls/7', conflicts: true, checks: 'failing', review: 'APPROVED', head: 'abc' });
    expect(cnbToPr(repo, { number: '8', state: 'open', blocked_on: 'status_check', statuses: { npc: { statuses: [{ context: 'build', state: 'pending' }] } } })).toMatchObject({ checks: 'pending', mergeState: 'blocked' });
    expect(cnbToPr(repo, { number: '4', state: 'closed', is_merged: true, closed_at: '2026-12-03T15:37:20Z' })).toMatchObject({ state: 'MERGED', checks: 'none', mergedAt: Date.parse('2026-12-03T15:37:20Z') });
    expect(cnbToPr(repo, { number: 'x' })).toBeUndefined();
  });
});
