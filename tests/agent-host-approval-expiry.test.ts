import { describe, expect, it } from 'vitest';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';

/** An approval nobody answers ends as a no, and says it expired (BLG-1227); a real answer doesn't. */

function host(timeoutMs: number): AgentHost {
  return new AgentHost({
    store: new Store(initialState('room', 'auto')),
    selfId: () => 'me',
    send: () => true,
    agent: () => ({ run: async () => 'ok' }),
    shares: {} as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => timeoutMs,
    refreshUsage: async () => undefined,
  });
}

describe('an approval that expires', () => {
  it('is a no, and onExpired says nobody answered', async () => {
    let expired = false;
    const answer = await host(20).ask('request', 'Send it?', 'detail', 'friend', 'room', { onExpired: () => (expired = true) });
    expect(answer).toBe('no');
    expect(expired).toBe(true);
  });

  it('a real no does not count as expired', async () => {
    const h = host(60_000);
    let expired = false;
    const pending = h.ask('request', 'Send it?', 'detail', 'friend', 'room', { onExpired: () => (expired = true) });
    expect(h.answerApproval('no')).toBe(true);
    expect(await pending).toBe('no');
    expect(expired).toBe(false);
  });
});
