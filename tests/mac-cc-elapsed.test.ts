import { describe, expect, it } from 'vitest';
import type { CcAgent } from '../src/core/claude-code/model.js';
import { agentElapsed, since } from '../packages/mac/src/claude-code/cc-model.js';

const H = 60 * 60_000;

describe('sub-agent elapsed words', () => {
  it('counts exactly under a day', () => {
    expect(since(45_000)).toBe('45s');
    expect(since(12 * 60_000)).toBe('12m');
    expect(since(H + 5 * 60_000)).toBe('1h 05m');
    expect(since(23 * H + 59 * 60_000)).toBe('23h 59m');
  });

  it('says "a while" past a day instead of hundreds of hours', () => {
    expect(since(24 * H)).toBe('a while');
    expect(since(309 * H + 50 * 60_000)).toBe('a while');
  });

  it('shows a long-gone agent as "a while ago"', () => {
    const now = 1_000 * H;
    const agent = { status: 'running', startedAt: now - (309 * H + 50 * 60_000), lastAt: now } as CcAgent;
    expect(agentElapsed(agent, now)).toBe('a while ago');
    expect(agentElapsed({ ...agent, startedAt: now - 3 * 60_000 }, now)).toBe('3m');
  });
});
