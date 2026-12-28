import { describe, expect, it } from 'vitest';
import { asksBeforeWork } from '../packages/mac/src/lib/work-asked.js';

/** Worktrees made outside Beluga in the Mac sidebar (packages/mac/src/layout/outside-model.ts), and what asks before it starts work. */

describe('work that asks first', () => {
  it('is everything that starts Claude or changes git; opening, running and showing things just happen', () => {
    for (const a of ['review_claude', 'commit', 'merge', 'merge_claude', 'compact', 'fix_checks']) expect(asksBeforeWork(a)).toBe(true);
    // Run is fine as is; PR, Fork, Archive and Hand Off open their own sheet or alert.
    for (const a of ['run', 'stop_run', 'finder', 'pr', 'fork', 'archive', 'delete', 'handoff', 'share', 'setup', 'restore']) expect(asksBeforeWork(a)).toBe(false);
  });
});
