import { describe, expect, it } from 'vitest';
import { parseContextEvent } from '../src/core/context-log.js';

describe('compaction in the chat', () => {

  it('reads peers’ JSON defensively', () => {
    expect(parseContextEvent('not json')).toBeUndefined();
    expect(parseContextEvent('7')).toBeUndefined();
    expect(parseContextEvent(JSON.stringify({ used: -5, window: 'big', trigger: 'sometimes', summary: '  ', breakdown: { conversation: 1 }, key: 3 }))).toEqual({});
    expect(parseContextEvent(JSON.stringify({ summary: 'x'.repeat(50_000) }))!.summary).toHaveLength(40_000);
  });
});
