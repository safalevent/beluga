import { describe, expect, it } from 'vitest';
import { fitJson, shapeFor } from '../src/telemetry/dialects.js';
import { type TurnFacts, turnSpans } from '../src/telemetry/turn.js';
import { TRACE_PROVIDER_IDS } from '../src/shared/trace-destinations.js';

/** Each trace tool's own reading of a turn (BLG-1014): what its docs say it needs, on its copy only. */

const now = 1_800_000_000_000;
const facts: TurnFacts = {
  runtime: 'claude',
  model: 'opus',
  resolvedModel: 'claude-opus-5-5',
  session: 'sess-abc',
  startedAt: now - 20_000,
  endedAt: now,
  outcome: 'ok',
  usage: { input: 1200, output: 800, cacheRead: 30000, cacheWrite: 500, cost: 0.42 },
  calls: [
    { model: 'claude-opus-5-5', at: now - 15_000, durationMs: 4000, usage: { input: 600, output: 300, cacheRead: 15000, cacheWrite: 500, cost: 0.2 }, requestId: 'r1' },
    { model: 'claude-opus-5-5', at: now - 2_000, durationMs: 2000, usage: { input: 600, output: 500, cacheRead: 15000, cacheWrite: 0, cost: 0.22 }, requestId: 'r2' },
  ],
  tools: [
    { id: 'toolu_1', name: 'Bash', startedAt: now - 10_000, endedAt: now - 9_000, ok: true, input: { command: 'npm test' }, output: '12 passed', requestId: 'r1' },
    { id: 'toolu_2', name: 'mcp__github__search', startedAt: now - 8_000, endedAt: now - 7_500, ok: false, error: 'tool_error', input: { q: 'x' }, output: 'boom', requestId: 'r1' },
  ],
  own: true,
  content: true,
  place: 'worktree',
  subagents: 0,
  compactions: 0,
  promptChars: 20,
  answerChars: 30,
  text: { prompt: 'run the tests please', answer: 'All 12 tests passed.' },
  context: { repo: 'beluga', branch: 'feat/x', task: 'BLG-42' },
  harness: { tools: ['Bash', 'Read'] },
} as TurnFacts;

const USER = 'traces-user-1';

describe('every tool', () => {
  it('never sends what the turn didn’t have: no text, no messages anywhere', () => {
    const { text: _t, ...rest } = facts;
    for (const id of TRACE_PROVIDER_IDS) {
      const list = shapeFor(id, USER)(turnSpans({ ...rest, tools: [], content: false } as TurnFacts, 'install'));
      expect(JSON.stringify(list), id).not.toMatch(/run the tests|All 12 tests/);
    }
  });
});

describe('fitJson', () => {
  it('leaves what fits, cuts plain text plainly, and keeps JSON valid when it cuts', () => {
    expect(fitJson('short', 10)).toBe('short');
    expect(fitJson('x'.repeat(20), 10)).toBe(`${'x'.repeat(9)}…`);
    const cut = fitJson(JSON.stringify({ a: 'é"\\'.repeat(500), b: ['y'.repeat(800), 'z'] }), 300);
    expect(cut.length).toBeLessThanOrEqual(300);
    expect(JSON.parse(cut)).toMatchObject({ b: [expect.any(String), 'z'] });
  });
});
