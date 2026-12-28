import { describe, expect, it } from 'vitest';
import { waitingNeeds } from '../src/companion/needs-you.js';
import { convTurns, convView } from '../src/companion/views.js';
import { ConvView, NeedsYou, TurnView, viewSchema } from '../src/companion/protocol.js';
import { Store, initialState } from '../src/core/store.js';
import type { ChatOrigin } from '../src/protocol.js';

const ME = 'me-me-me-me-me-me-me-me-me-me-me0';
const ORIGIN: ChatOrigin = { ref: `${ME}/ws:src`, title: 'Fix the login', agent: { runtime: 'codex', label: 'Codex' }, chainId: 'c1', hop: 2, messageId: 'm1' };

function storeWith() {
  const base = initialState('room', 'auto');
  const store = new Store({ ...base, selfId: ME });
  store.dispatch({ type: 'agent_event', owner: ME, requestId: 'm1', requester: ME, event: 'started', text: '', ts: 1000, channel: 'ws:tgt', fromChat: { origin: ORIGIN, text: 'Please check **this**' } });
  store.dispatch({ type: 'agent_event', owner: ME, requestId: 'm1', requester: ME, event: 'done', text: 'It works', ts: 2000, channel: 'ws:tgt' });
  store.dispatch({ type: 'agent_event', owner: ME, requestId: 'r2', requester: ME, event: 'done', text: 'Plain', ts: 3000, channel: 'ws:tgt' });
  return store;
}

describe('a message from another chat on the phone', () => {
  it('an older phone reads the turn without the field', () => {
    const { turns } = convTurns(storeWith().getState(), { macName: 'Mac' } as never, 'ws:tgt');
    const { origin: _origin, ...older } = turns[0]!;
    expect(TurnView.safeParse(older).success).toBe(true);
  });
});

describe('what the phone keeps after it parses a view (BLG-289)', () => {
  const ctx = { macName: 'Mac', refs: { output: () => undefined } } as never;

  it('the conv view keeps the turn’s origin', () => {
    const parsed = viewSchema('conv:ws:tgt' as never).parse(convView(storeWith().getState(), ctx, 'conv:ws:tgt' as never)) as ConvView;
    expect(parsed.turns[0]!.origin).toMatchObject({ ref: ORIGIN.ref, title: 'Fix the login', agent: 'Codex', prose: { text: expect.stringContaining('Please check') } });
  });

  it('the chain decision keeps its kind and its Continue and Stop', () => {
    const store = storeWith();
    store.dispatch({ type: 'approval_add', approval: { id: 'q1', kind: 'chain', title: 'Agents sent 4 messages between these chats.', detail: 'x', channel: 'ws:src', askedAt: 1, timeoutMs: 60_000, once: true } });
    const need = NeedsYou.parse(waitingNeeds(store.getState()).find((n) => n.id === 'approval:q1'));
    expect(need).toMatchObject({ kind: 'decision', title: 'Agents sent 4 messages between these chats.' });
    expect(need.actions.map((a) => [a.label, a.method, a.args])).toEqual([
      ['Continue', 'host.answerApproval', ['yes', 'q1']],
      ['Stop', 'host.answerApproval', ['no', 'q1']],
    ]);
  });
});
