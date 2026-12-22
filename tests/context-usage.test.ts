import { describe, expect, it } from 'vitest';
import {
  autoCompactDue,
  breakdownFrom,
  contextTokens,
  contextWindowFor,
} from '../src/shared/context-usage.js';

describe('context accounting', () => {
  it('counts what the model saw: fresh input plus cache reads and cache writes (not output)', () => {
    expect(contextTokens({ input_tokens: 1_200, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 6_800 })).toBe(98_000);
    expect(contextTokens({ input_tokens: 500 })).toBe(500);
    expect(contextTokens({ input_tokens: null, cache_read_input_tokens: null })).toBe(0);
    expect(contextTokens(undefined)).toBe(0);
  });

  it('knows each model’s window: what Claude Code reported, else 1M for 1M models and [1m] picks, else 200k', () => {
    for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-4-6', 'opus', 'sonnet', 'haiku', 'fable', 'us.anthropic.claude-opus-5-5', 'anthropic.claude-sonnet-5-5-v1:0']) {
      expect(contextWindowFor(m), m).toBe(1_000_000);
    }
    for (const m of ['claude-haiku-4-5', 'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-5-sonnet-20241022', 'something-else']) {
      expect(contextWindowFor(m), m).toBe(200_000);
    }
    expect(contextWindowFor('claude-opus-5-5', 200_000)).toBe(200_000);
    expect(contextWindowFor('claude-opus-5-5[1m]')).toBe(1_000_000);
    expect(contextWindowFor('sonnet[1m]')).toBe(1_000_000);
    expect(contextWindowFor('claude-sonnet-5-1m')).toBe(1_000_000);
    expect(contextWindowFor(undefined)).toBe(200_000);
    expect(contextWindowFor('claude-opus-5-5', 1_000_000)).toBe(1_000_000);
    expect(contextWindowFor('claude-opus-5-5[1m]', 0)).toBe(1_000_000);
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

describe('context breakdown', () => {
  const report = {
    categories: [
      { name: 'System prompt', tokens: 3_000, kind: 'used' },
      { name: 'System tools', tokens: 12_000, kind: 'used' },
      { name: 'Memory files', tokens: 5_000, kind: 'used' },
      { name: 'Messages', tokens: 80_000, kind: 'used' },
      { name: 'Free space', tokens: 80_000, kind: 'free' },
      { name: 'Autocompact buffer', tokens: 20_000, kind: 'buffer' },
      { name: 'MCP tools (deferred)', tokens: 9_000, kind: 'deferred' },
    ],
    messageBreakdown: { toolCallTokens: 6_000, toolResultTokens: 30_000 },
  };

  it('splits into conversation, tool results and system & files, scaled to what the model saw', () => {
    expect(breakdownFrom(report, 100_000)).toEqual({ conversation: 44_000, tools: 36_000, system: 20_000 });
    const scaled = breakdownFrom(report, 50_000)!;
    expect(scaled.conversation + scaled.tools + scaled.system).toBe(50_000);
  });
});
