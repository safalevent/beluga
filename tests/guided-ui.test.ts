import { describe, expect, it } from 'vitest';
import { type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import type { PeerInfo } from '../src/protocol.js';
import { personMenu } from '../src/ui/menus.js';

const peers: PeerInfo[] = [
  { peerId: 'me', name: 'kay', agent: true, shares: [{ name: 'app', writable: true }] },
  { peerId: 'b', name: 'bob', agent: true, shares: [{ name: 'api', writable: false }] },
  { peerId: 'c', name: 'cat', agent: false, shares: [] },
];
const room = (): AppState => reduce(reduce(initialState("kay's room"), { type: 'peers', peers }), { type: 'welcome', self: peers[0]! });

describe('menus', () => {
  it('offers actions for a friend', () => {
    const levels = ['trust:blocked', 'trust:ask', 'trust:trusted', 'trust:full'];
    const spec = personMenu(room(), 1)!;
    expect(spec.options.map((o) => o.id)).toEqual([...levels, 'ask', 'person-invite-ws', 'person-share', 'follow', 'browse']);
    expect(spec.options.find((o) => o.id === 'trust:ask')?.label).toBe('◉ Ask me each time');
    const followed = reduce(reduce(room(), { type: 'follow', peerId: 'b' }), { type: 'trust', peerId: 'b', trusted: true });
    expect(personMenu(followed, 1)!.options.map((o) => o.id)).toEqual([...levels, 'ask', 'person-invite-ws', 'person-share', 'unfollow', 'browse']);
    expect(personMenu(followed, 1)!.options.find((o) => o.id === 'trust:trusted')?.label).toBe('◉ Trusted');
    expect(personMenu(reduce(room(), { type: 'full_trust', peerId: 'b', trusted: true }), 1)!.intro.join(' ')).toContain('Now: Full trust');
    expect(personMenu(room(), 2)!.options.map((o) => o.id)).toEqual([...levels, 'person-invite-ws', 'person-share', 'follow']); // no Claude, no shares
    const offering = reduce(room(), { type: 'peers', peers: peers.map((p) => (p.peerId === 'b' ? { ...p, projects: ['api'] } : p)) });
    expect(personMenu(offering, 1)!.options.map((o) => o.id)).toContain('person-remote-ws');
    expect(personMenu(room(), 9)).toBeUndefined();
  });

});

