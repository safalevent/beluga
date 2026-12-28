import { describe, expect, it } from 'vitest';
import { autoCompactDue, contextTokens } from '../src/shared/context-usage.js';

describe('context accounting', () => {
  it('counts what the model saw: fresh input plus cache reads and cache writes (not output)', () => {
    expect(contextTokens({ input_tokens: 1_200, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 6_800 })).toBe(98_000);
    expect(contextTokens({ input_tokens: 500 })).toBe(500);
    expect(contextTokens({ input_tokens: null, cache_read_input_tokens: null })).toBe(0);
    expect(contextTokens(undefined)).toBe(0);
  });
});

describe('auto-compact threshold', () => {
  it('is due at or past the threshold, only when on, not while compacting, and once per run', () => {
    const info = (pct: number) => ({ used: pct * 2_000, window: 200_000 });
    expect(autoCompactDue({ on: true, at: 85, info: info(85) })).toBe(true);
    expect(autoCompactDue({ on: true, at: 85, info: info(84) })).toBe(false);
    expect(autoCompactDue({ on: false, at: 85, info: info(99) })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85 })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85, info: { ...info(95), compacting: true } })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85, info: info(95), triedSinceRun: true })).toBe(false);
    // A threshold outside the range counts as its nearest end.
    expect(autoCompactDue({ on: true, at: 10, info: info(71) })).toBe(true);
  });
});
