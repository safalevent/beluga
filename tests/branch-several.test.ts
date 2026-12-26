import { describe, expect, it } from 'vitest';
import { type WorktreeNext, nextOfSeveral, pickLabel } from '../src/core/branch-several.js';
import type { BranchStepId } from '../src/core/branch-state.js';

const w = (id: string, step?: BranchStepId, waits = false): WorktreeNext => ({ id, waits, ...(step ? { step: { id: step, label: step, hint: '' } } : {}) });

describe('nextOfSeveral: one click only where it can’t surprise', () => {
  it('takes a shared one-click step in each worktree that is ready, and leaves out those with nothing to do or that wait', () => {
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr'), w('c')])).toMatchObject({ kind: 'together', ids: ['a', 'b'], total: 3 });
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr', true), w('c', 'merge_pr')])).toMatchObject({ kind: 'together', ids: ['a', 'c'], total: 3 });
  });

  it('opens the menu when steps differ, or when each would ask on its own', () => {
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'archive')])).toEqual({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'delete'), w('b', 'delete')])).toMatchObject({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'fix_checks'), w('b', 'fix_checks')])).toMatchObject({ kind: 'pick', count: 2 });
    // The others wait: a lone ready one isn't "all".
    expect(nextOfSeveral([w('a', 'merge_pr'), w('b', 'merge_pr', true)])).toMatchObject({ kind: 'pick', count: 2 });
  });

  it('archives them all (the whole chat) only when every worktree is done', () => {
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive')])).toMatchObject({ kind: 'together', ids: ['a', 'b'] });
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive'), w('c')])).toMatchObject({ kind: 'pick', count: 2 });
    expect(nextOfSeveral([w('a', 'archive'), w('b', 'archive', true)])).toMatchObject({ kind: 'pick', count: 2 });
  });

  it('names the one worktree with something to do', () => {
    expect(nextOfSeveral([w('a'), w('b', 'commit')])).toMatchObject({ kind: 'one', id: 'b' });
    expect(nextOfSeveral([w('a'), w('b', 'commit', true)])).toEqual({ kind: 'pick', count: 1 });
    expect(nextOfSeveral([w('a'), w('b')])).toEqual({ kind: 'none' });
  });
});

describe('pickLabel: what the button that only opens the menu says', () => {
  const says = (worktrees: WorktreeNext[], letters?: number): string => {
    const next = nextOfSeveral(worktrees);
    return next.kind === 'pick' ? pickLabel(next, letters) : next.kind;
  };

  it('names the step they share, and how many can take it now', () => {
    expect(says([w('a', 'merge'), w('b', 'merge'), w('c', 'merge')])).toBe('Merge 3…');
    expect(says([w('a', 'merge'), w('b', 'merge'), w('c', 'merge', true)])).toBe('Merge 2 of 3…');
    expect(says([w('a', 'merge'), w('b', 'merge'), w('c')])).toBe('Merge 2 of 3…');
    expect(says([w('a', 'merge_pr'), w('b', 'merge_pr', true)])).toBe('Merge 1 of 2…');
  });

  it('only counts them when the steps differ, none can go now, or the step has no words here', () => {
    expect(says([w('a', 'merge'), w('b', 'merge'), w('c', 'commit', true)])).toBe('3 Next Steps');
    expect(says([w('a', 'merge', true), w('b', 'merge', true)])).toBe('2 Next Steps');
    expect(says([w('a', 'land_on'), w('b', 'land_on')])).toBe('2 Next Steps');
    expect(says([w('a'), w('b', 'commit', true)])).toBe('Next Step');
  });

  it('keeps short words in a narrow header, else the number', () => {
    expect(says([w('a', 'merge'), w('b', 'merge')], 11)).toBe('Merge 2…');
    expect(says([w('a', 'resolve_pr'), w('b', 'resolve_pr')], 11)).toBe('2');
    expect(says([w('a', 'merge'), w('b', 'commit')], 11)).toBe('2');
    expect(says([w('a', 'merge'), w('b', 'merge')], 5)).toBe('2');
  });
});
