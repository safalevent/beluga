import { describe, expect, it } from 'vitest';
import { chatHitOf } from '../packages/mac/src/layout/sidebar-search-model.js';

describe('chatHitOf', () => {
  it('turns an older computer’s message hit into a chat hit with its word marked', () => {
    const old = { channel: 'ws:a', place: 'api › a', who: 'k', text: 'we notify the user', at: 3, ts: 9, id: 'i1' };
    const hit = chatHitOf(old);
    expect(hit).toMatchObject({ channel: 'ws:a', place: 'api › a', ts: 9, count: 1, titleRanges: [] });
    const [e] = hit.excerpts;
    expect(e).toMatchObject({ id: 'i1', ts: 9, who: 'k' });
    expect(e!.ranges.map(([a, b]) => e!.text.slice(a, b))).toEqual(['notify']);
    const same = chatHitOf(hit);
    expect(same).toBe(hit);
  });
});
