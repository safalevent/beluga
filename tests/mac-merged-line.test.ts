import { describe, expect, it } from 'vitest';
import { isMergedItem, withoutDoubleMerge } from '../packages/mac/src/chat/merged-model.js';
import type { LogItem } from '../src/core/store.js';

const line = (id: string, more: Partial<Extract<LogItem, { type: 'system' }>> = {}): LogItem => ({ id, type: 'system', channel: 'ws:w1', text: id, ts: 1, level: 'info', ...more });
const merged = (id: string, number?: number) => line(id, { merged: { into: 'main', ...(number !== undefined ? { number } : {}) } });
const shipped = (id: string, number: number) => line(id, { shipped: { number, into: 'main' } });

describe('the merged line', () => {
  it('tells a merge line from a shipped one', () => {
    expect(isMergedItem(merged('m', 1))).toBe(true);
    expect(isMergedItem(shipped('s', 1))).toBe(false);
  });

  it('gives way to Continue After Merge’s divider for the same PR right after it', () => {
    expect(withoutDoubleMerge([merged('m', 4), shipped('s', 4)]).map((l) => l.id)).toEqual(['s']);
    // Something said between them, another PR, or a merge without one: both stay.
    expect(withoutDoubleMerge([merged('m', 4), line('x'), shipped('s', 4)]).map((l) => l.id)).toEqual(['m', 'x', 's']);
    expect(withoutDoubleMerge([merged('m', 3), shipped('s', 4)]).map((l) => l.id)).toEqual(['m', 's']);
    expect(withoutDoubleMerge([merged('m'), shipped('s', 4)]).map((l) => l.id)).toEqual(['m', 's']);
    const same = [line('a'), merged('m', 4)];
    expect(withoutDoubleMerge(same)).toBe(same);
  });

  it('folds merges one right after another into one line', () => {
    const into = (id: string, where: string, number?: number) => line(id, { merged: { into: where, ...(number !== undefined ? { number } : {}) } });
    const out = withoutDoubleMerge([line('a'), into('m1', 'the main folder'), into('m2', 'origin/main', 7), into('m3', 'origin/main'), line('b')]);
    expect(out.map((l) => l.id)).toEqual(['a', 'm1', 'b']);
    const m = out[1] as Extract<LogItem, { type: 'system' }>;
    expect(m.merged).toEqual({ into: 'the main folder and origin/main', number: 7 });
    // Something said between them: two lines.
    expect(withoutDoubleMerge([into('m1', 'x'), line('a'), into('m2', 'y')]).map((l) => l.id)).toEqual(['m1', 'a', 'm2']);
  });
});
