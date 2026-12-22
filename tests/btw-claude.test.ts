import { describe, expect, it, vi } from 'vitest';
import type { BtwRequest } from '../src/agent/btw.js';

// Claude Code for askBtw: yields what each test scripts.
const claude: { messages: object[] } = { messages: [] };
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: () =>
    (async function* () {
      yield* claude.messages;
    })(),
}));
const { askBtw } = await import('../src/agent/runtime/claude/btw.js');

const req = (): BtwRequest => ({ question: 'q', cwd: '/tmp/wt', signal: new AbortController().signal, onText: () => undefined });
const assistant = (...content: object[]) => ({ type: 'assistant', message: { content } });
const success = (result: string, stop = 'end_turn') => ({ type: 'result', subtype: 'success', result, stop_reason: stop });

describe('a side question on Claude Code (/btw)', () => {
  it("falls back to the words in Claude's reply when the stream and the result are empty (BLG-729)", async () => {
    claude.messages = [assistant({ type: 'thinking', thinking: '' }, { type: 'text', text: 'From the reply' }), success('')];
    expect(await askBtw(req())).toBe('From the reply');
  });
});
