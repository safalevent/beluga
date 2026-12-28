import { describe, expect, it } from 'vitest';
import { buildCommitAppend } from '../src/agent/prompt.js';
import type { OpenPr } from '../src/agent/types.js';

/**
 * What a worktree's agent is told about committing and pushing (BLG-840): with an open pull request
 * it keeps it current, unless the owner said not to, and its last answer always says where the work is.
 */

const open = (more: Partial<OpenPr> = {}): OpenPr => ({ number: 398, url: 'https://github.com/o/r/pull/398', branch: 'beluga/inline-component-preview', push: true, ...more });

describe('buildCommitAppend', () => {
  it('the owner’s setting off: never push, and say it isn’t on the PR yet', () => {
    const text = buildCommitAppend(open({ push: false }));
    expect(text).toContain('The owner pushes to it themselves');
    expect(text).toContain('never push, merge, rebase');
    expect(text).toContain('not on PR #398 yet');
    expect(text).not.toContain('git push');
  });

  it('someone’s fork PR checked out here: nothing to push to, and it says so', () => {
    const text = buildCommitAppend(open({ fork: true }));
    expect(text).toContain("from someone else's fork: you can't push to it");
    expect(text).toContain('not on PR #398');
    expect(text).not.toContain('git push');
  });
});
