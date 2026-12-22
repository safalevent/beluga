import { describe, expect, it } from 'vitest';
import { type Action, initialState, reduceDomain, stampAction } from '../src/core/store.js';
import type { PeerInfo } from '../src/protocol.js';

const me: PeerInfo = { peerId: 'me', name: 'kay', shares: [], agent: true };
const bob: PeerInfo = { peerId: 'bob', name: 'bob', shares: [], agent: true };

const SCRIPT: readonly Action[] = [
  { type: 'welcome', self: me },
  { type: 'peers', peers: [me, bob] },
  { type: 'chat', id: 'c1', from: 'bob', text: 'hi', ts: 1, byAgent: false },
  { type: 'system', text: 'Joined' },
  { type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'bob', event: 'started', text: '', ts: 2 },
  { type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'bob', event: 'text', text: 'working', ts: 3 },
  { type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'bob', event: 'compact', text: JSON.stringify({ pre: 100_000, post: 20_000 }), ts: 4, channel: 'room' },
  { type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'bob', event: 'done', text: 'finished', ts: 5 },
  { type: 'notice_add', notice: { kind: 'done', title: 'Claude finished', body: 'finished' } },
];

describe('reduceDomain', () => {
  it('is pure for stamped actions: every client replaying them gets the same state', () => {
    const stamped = SCRIPT.map(stampAction);
    const replay = (): unknown => stamped.reduce(reduceDomain, initialState('room'));
    const a = replay();
    const b = replay();
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('stamps only what needs the clock or a counter, and only once', () => {
    const system = stampAction({ type: 'system', text: 'x' });
    expect(system).toMatchObject({ id: expect.any(String), ts: expect.any(Number) });
    expect(stampAction(system)).toBe(system);
    const chat: Action = { type: 'chat', id: 'c', from: 'me', text: 'x', ts: 1, byAgent: false };
    expect(stampAction(chat)).toBe(chat);
    const event = stampAction<Action>({ type: 'agent_event', owner: 'me', requestId: 'r', requester: 'me', event: 'started', text: '', ts: 1 });
    expect(event.type === 'agent_event' && event.itemId).toEqual(expect.any(String));
  });
});

