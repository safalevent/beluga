import { describe, expect, it } from 'vitest';
import { type WorktreeNext, nextOfSeveral } from '../src/core/branch-several.js';
import type { BranchStepId } from '../src/core/branch-state.js';

const w = (id: string, step?: BranchStepId, waits = false): WorktreeNext => ({ id, waits, ...(step ? { step: { id: step, label: step, hint: '' } } : {}) });

describe('nextOfSeveral: one click only where it can’t surprise', () => {
  it('takes a shared one-click step in each worktree that is ready, and leaves out those with nothing to do or that wait', () => {
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr'), w('c')])).toMatchObject({ kind: 'together', ids: ['a', 'b'], total: 3 });
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr', true), w('c', 'merge_pr')])).toMatchObject({ kind: 'together', ids: ['a', 'c'], total: 3 });
  });

  it('opens the menu when steps differ, or when each would ask on its own', () => {
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'archive')])).toEqual({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'delete'), w('b', 'delete')])).toEqual({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'fix_checks'), w('b', 'fix_checks')])).toEqual({ kind: 'pick', count: 2 });
    // The others wait: a lone ready one isn't "all".
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr', true)])).toEqual({ kind: 'pick', count: 2 });
  });

  it('archives them all (the whole chat) only when every worktree is done', () => {
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive')])).toMatchObject({ kind: 'together', ids: ['a', 'b'] });
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive'), w('c')])).toEqual({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive', true)])).toEqual({ kind: 'pick', count: 2 });
  });

  it('names the one worktree with something to do', () => {
    expect(nextOfSeveral([w('a'), w('b', 'commit')])).toMatchObject({ kind: 'one', id: 'b' });
    expect(nextOfSeveral([w('a'), w('b', 'commit', true)])).toEqual({ kind: 'pick', count: 1 });
    expect(nextOfSeveral([w('a'), w('b')])).toEqual({ kind: 'none' });
  });
});
