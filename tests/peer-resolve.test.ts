import { describe, expect, it } from 'vitest';
import { createRoomBridge, describePeers } from '../src/core/agent-bridge.js';
import { type PeerState, matches, noPeerMessage, resolvePeer, validPeerNames } from '../src/core/peer-resolve.js';
import type { Session } from '../src/core/session.js';

/** BLG-1246: peer tools find the owner of a worktree shared with you, by name, @name or id, even outside the room. */

const ME = 'me-id';
const BOB = 'bob-id-1234567890';
const FATI = 'B2KMkTm7283e_mculQVTJBE251y5-XMj';
const MIA = 'mia-id';

/** The network with these friends (only the fields the resolver reads). */
const withFriends = (friends: ReadonlyArray<Record<string, unknown>>): Partial<PeerState> => ({ network: { ...state().network, friends } } as unknown as Partial<PeerState>);

const state = (over: Partial<PeerState> = {}): PeerState =>
  ({
    self: { peerId: ME, name: 'Kayra' },
    peers: [
      { peerId: ME, name: 'Kayra', shares: [], agent: true },
      { peerId: BOB, name: 'Bob Stone', shares: [], agent: true },
    ],
    shared: [{ owner: FATI, id: 'ws1', name: 'thesis-defense-materials', project: 'thesis', role: 'contribute', share: 'ws-ws1', via: 'mesh' }],
    network: { enabled: true, friends: [{ peerId: FATI, name: 'fatiiates', online: true }, { peerId: MIA, name: 'Mia', online: true }], groups: [], invitations: [], pendingJoins: [], messages: {} },
    ...over,
  }) as unknown as PeerState;

describe('resolvePeer', () => {
  it('finds someone in the room by name, any case', () => {
    expect(resolvePeer(state(), ME, 'bob stone')).toMatchObject({ peerId: BOB, where: 'room', name: 'Bob Stone' });
  });

  it('takes @name, as written after "@"', () => {
    expect(resolvePeer(state(), ME, '@bobstone')).toMatchObject({ peerId: BOB, where: 'room' });
    expect(resolvePeer(state(), ME, '@fatiiates')).toMatchObject({ peerId: FATI, where: 'shared' });
  });

  it('takes a peer id', () => {
    expect(resolvePeer(state(), ME, BOB)).toMatchObject({ where: 'room', name: 'Bob Stone' });
    expect(resolvePeer(state(), ME, FATI)).toMatchObject({ where: 'shared', name: 'fatiiates' });
  });

  it('finds the owner of a worktree shared with you who is not in the room', () => {
    const found = resolvePeer(state(), ME, 'fatiiates');
    expect(found).toMatchObject({ peerId: FATI, where: 'shared' });
    expect(found?.room).toBeUndefined();
  });

  it('then a friend on the network', () => {
    expect(resolvePeer(state(), ME, 'mia')).toMatchObject({ peerId: MIA, where: 'friend' });
  });

  it('prefers the room over a friend of the same name', () => {
    const s = state(withFriends([{ peerId: 'other', name: 'Bob Stone', online: true }]));
    expect(resolvePeer(s, ME, 'Bob Stone')?.peerId).toBe(BOB);
  });

  it('finds nobody for an unknown name', () => {
    expect(resolvePeer(state(), ME, 'zed')).toBeUndefined();
    expect(resolvePeer(state(), ME, '  ')).toBeUndefined();
  });

  it('lists the valid names in its error', () => {
    expect(validPeerNames(state(), ME)).toEqual(['Bob Stone', 'fatiiates (not in the room)']);
    const text = noPeerMessage(state(), ME, 'zed');
    expect(text).toContain('No peer named "zed"');
    expect(text).toContain('Bob Stone, fatiiates (not in the room)');
  });
});

describe('peer tools for the owner of a shared worktree outside the room', () => {
  const fake = (over: Partial<PeerState> = {}, meshRoute = true) => {
    const offers: Array<{ to: string; file: string }> = [];
    const st = { ...state(over), granted: {}, friendFolders: [] };
    const session = {
      selfId: ME,
      host: { currentChannel: 'ws:ws1', viaIn: () => undefined },
      store: { getState: () => st },
      findPeer: (name: string) => st.peers.find((p) => matches(name.trim(), p)),
      meshRoute: meshRoute ? () => true : undefined,
      remote: {
        sendFile: async (to: string, file: string) => {
          offers.push({ to, file });
          return `Offered ${file}`;
        },
        getFile: async () => '/tmp/x',
      },
      files: { listFiles: async (at: { owner: string }) => [{ name: at.owner }] },
    } as unknown as Session;
    return { bridge: createRoomBridge(session, () => '/tmp', 'ws:ws1'), offers, session };
  };

  it('send_file reaches them by display name over the network', async () => {
    const { bridge, offers } = fake();
    await expect(bridge.sendFile('fatiiates', '/tmp/a.pdf')).resolves.toContain('Offered');
    expect(offers).toEqual([{ to: FATI, file: '/tmp/a.pdf' }]);
  });

  it('send_file by peer id works too', async () => {
    const { bridge, offers } = fake();
    await bridge.sendFile(FATI, '/tmp/a.pdf');
    expect(offers[0]?.to).toBe(FATI);
  });

  it('send_file says they are offline instead of failing quietly', async () => {
    const { bridge } = fake(withFriends([{ peerId: FATI, name: 'fatiiates', online: false }]));
    await expect(bridge.sendFile('fatiiates', '/tmp/a.pdf')).rejects.toThrow(/offline/);
  });

  it('send_file to an older Beluga that cannot take it says so', async () => {
    const old = { peerId: FATI, name: 'fatiiates', online: true, beluga: { version: '0.6.0+mac.1.0.0', can: ['share.project'] } };
    const { bridge } = fake(withFriends([old]));
    await expect(bridge.sendFile('fatiiates', '/tmp/a.pdf')).rejects.toThrow(/update Beluga/);
  });

  it('get_peer_file and run_on_peer name the network tool to use instead', async () => {
    const { bridge } = fake();
    await expect(Promise.resolve().then(() => bridge.getPeerFile('fatiiates', '~/a.txt'))).rejects.toThrow(/get_file/);
    await expect(Promise.resolve().then(() => bridge.runOnPeer!('fatiiates', 'ls'))).rejects.toThrow(/run_on/);
    await expect(Promise.resolve().then(() => bridge.askAgent('fatiiates', 'hi'))).rejects.toThrow(/ask_person/);
  });

  it('list_peer_files takes their id and their worktree share', async () => {
    const { bridge } = fake();
    await expect(bridge.listPeerFiles(FATI, 'ws-ws1', '')).resolves.toEqual([{ name: FATI }]);
    await expect(Promise.resolve().then(() => bridge.listPeerFiles('fatiiates', 'nope', ''))).rejects.toThrow(/shares no folder/);
  });

  it('an unknown name lists the valid names', async () => {
    const { bridge } = fake();
    await expect(bridge.sendFile('zed', '/tmp/a.pdf')).rejects.toThrow(/Valid names: Bob Stone, fatiiates \(not in the room\)/);
  });

  it('list_peers shows them, marked as not in the room', () => {
    const { session } = fake();
    const peers = describePeers(session);
    expect(peers.map((p) => p.name)).toEqual(['Kayra', 'Bob Stone', 'fatiiates']);
    expect(peers[2]).toMatchObject({ in_room: false, shares: ['ws-ws1'], workspaces: [{ name: 'thesis-defense-materials', project: 'thesis', role: 'can ask their agent there' }] });
    expect(peers[2]?.reach).toContain('send_file');
    expect(peers[1]?.in_room).toBeUndefined();
  });
});
