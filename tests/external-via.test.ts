import { describe, expect, it } from 'vitest';
import { convTurns } from '../src/companion/views.js';
import { initialState, reduce } from '../src/core/store.js';
import { ChatBody } from '../src/protocol.js';

const VIA = { id: 'abc123abc123', name: 'GrokBot', creationSource: 'mcp' as const };
const FRAME = { kind: 'chat', text: 'do the thing', byAgent: false, channel: 'ws:w1', via: VIA };

/** A Mac from before `via`: its schema knows the rest of the frame. */
const OldChatBody = ChatBody.omit({ via: true });

describe('the via label', () => {
  it('rides the chat frame and stays with the message', () => {
    expect(ChatBody.parse(FRAME).via).toEqual(VIA);
    const state = reduce(initialState('room', 'ask'), { type: 'chat', id: 'm1', from: 'kay', text: 'do the thing', ts: 1, byAgent: false, channel: 'ws:w1', via: VIA });
    expect(state.log[0]).toMatchObject({ type: 'chat', via: VIA, text: 'do the thing' });
  });

  it('an old client that does not know via still shows the message', () => {
    const old = OldChatBody.parse(FRAME);
    expect(old).toMatchObject({ kind: 'chat', text: 'do the thing', channel: 'ws:w1' });
    expect('via' in old).toBe(false);
  });

  it('a message with no via stays as it was', () => {
    const { via: _via, ...plain } = FRAME;
    expect(ChatBody.parse(plain).via).toBeUndefined();
  });

  it('refuses a name past the limit by dropping nothing silently', () => {
    expect(ChatBody.safeParse({ ...FRAME, via: { ...VIA, name: 'x'.repeat(81) } }).success).toBe(false);
  });

  it('reaches the phone on the message, and a message from it cannot be edited there', () => {
    let state = reduce(initialState('room', 'ask'), { type: 'welcome', self: { peerId: 'kay', name: 'kay', agent: true, shares: [] } });
    state = reduce(state, { type: 'chat', id: 'm1', from: 'kay', text: 'do the thing', ts: 1, byAgent: false, channel: 'ws:w1', via: VIA });
    const { turns } = convTurns(state, { refs: { mint: (x: string) => x } } as never, 'ws:w1');
    expect(turns[0]).toMatchObject({ who: 'you', via: 'GrokBot' });
    expect(turns[0]?.edit).toBeUndefined();
  });
});
