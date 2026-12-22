import { describe, expect, it } from 'vitest';
import type { View } from '../src/core/store.js';
import { NO_SPLIT, type SplitState, savedSplit } from '../packages/mac/src/layout/split/split-model.js';

/** Chats side by side (BLG-1498): the focused pane is the window's page; a split's chats stay together. */
const ws = (id: string): View => ({ kind: 'workspace', id, tab: 'chat' });
const ids = (split: SplitState): string[] => split.panes.map((p) => (p.view.kind === 'workspace' ? p.view.id : p.view.kind));

describe('chats side by side', () => {
  it('keeps only chats it can open again from a saved split', () => {
    expect(savedSplit({ panes: [{ view: ws('a') }, { view: { kind: 'tasks' } }] })).toEqual(NO_SPLIT);
    const back = savedSplit({ panes: [{ view: ws('a') }, { view: { kind: 'assistant', chat: 'x' } }], focus: 9, sizes: [3, 1], full: true });
    expect([ids(back), back.focus, back.full, back.sizes]).toEqual([['a', 'assistant'], 0, false, [0.75, 0.25]]);
  });
});
