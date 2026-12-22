import { describe, expect, it } from 'vitest';
import { cleanedText } from '../packages/mac/src/views/usage/usage-model.js';

describe('what a cleanup says it did', () => {
  it('says the space it freed and what went', () => {
    expect(cleanedText({ archived: 2, removed: 1, kept: 0, bytes: 3 * 1024 ** 3 })).toEqual({ title: 'Freed about 3.0 GB', detail: ['Archived 2 worktrees.', 'Removed 1 sub-agent worktree.'] });
  });
  it('claims no space when nothing went or no size is known, and stays quiet when all of it failed', () => {
    expect(cleanedText({ archived: 0, removed: 0, kept: 2, bytes: 0 })?.title).toBe('Nothing was removed');
    expect(cleanedText({ archived: 1, removed: 0, kept: 0, bytes: 0 })?.title).toBe('Cleaned up');
    expect(cleanedText({ archived: 0, removed: 0, kept: 0, bytes: 0 })).toBeUndefined();
  });
});
