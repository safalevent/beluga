import { describe, expect, it } from 'vitest';
import { withoutDoubleMerge } from '../packages/mac/src/chat/merged-model.js';
import type { LogItem } from '../src/core/store.js';

const line = (id: string, more: Partial<Extract<LogItem, { type: 'system' }>> = {}): LogItem => ({ id, type: 'system', channel: 'ws:w1', text: id, ts: 1, level: 'info', ...more });
const merged = (id: string, number?: number) => line(id, { merged: { into: 'main', ...(number !== undefined ? { number } : {}) } });

describe('the merged line', () => {
  it('takes in an older Push main line right after a merge', () => {
    const pushed = line('p', { text: 'Pushed 6 commits to origin/main' });
    const out = withoutDoubleMerge([line('m', { merged: { into: 'the main folder' } }), pushed]);
    expect(out.map((l) => l.id)).toEqual(['m']);
    expect((out[0] as Extract<LogItem, { type: 'system' }>).merged?.into).toBe('the main folder and origin/main');
    // On its own, or a push that didn't go: it stays as it is.
    expect(withoutDoubleMerge([line('a'), pushed]).map((l) => l.id)).toEqual(['a', 'p']);
    expect(withoutDoubleMerge([merged('m'), line('x', { text: 'Pushed 1 commit to origin/main', level: 'warn' })]).map((l) => l.id)).toEqual(['m', 'x']);
  });
});
