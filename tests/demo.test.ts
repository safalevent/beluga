import { afterEach, describe, expect, it } from 'vitest';
import { createMockBackend } from '../src/agent/mock.js';
import type { RoomBridge } from '../src/agent/types.js';
import { createDemoFolders, startDemoFriend } from '../src/demo.js';
import { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { deriveKeys, generateSecret } from '../src/net/crypto.js';
import { startHub, type Hub } from '../src/net/hub.js';
import { PeerClient } from '../src/net/peer-client.js';
import { waitFor } from './helpers.js';

const bridge = { writeReport: async () => undefined } as unknown as RoomBridge;

describe('mock Claude', () => {
  it('stops when aborted', async () => {
    const controller = new AbortController();
    const p = createMockBackend(bridge, 1).run({
      prompt: 'x',
      requesterName: 'kay',
      viaAgent: false,
      context: [],
      scope: 'folder',
      signal: controller.signal,
      onEvent: () => undefined,
      onFileTouched: () => undefined,
      canUseTool: async () => true,
    });
    controller.abort();
    await expect(p).rejects.toThrow('aborted');
  });
});

describe('demo', () => {
  let hub: Hub;
  const sessions: Session[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.stop();
    await hub?.close();
  });

  it('adds a pretend friend who chats back and lends their Claude', async () => {
    const keys = deriveKeys(generateSecret());
    hub = await startHub({ keys });
    const url = `ws://127.0.0.1:${hub.port}`;
    const { bob: folder } = createDemoFolders();
    const store = new Store(initialState('room'));
    const me = new Session({ client: new PeerClient({ url, keys, profile: { name: 'kay', shares: [], agent: false } }), store, shares: new ShareService([]), agentCwd: '/tmp' });
    me.start();
    sessions.push(me, startDemoFriend(url, keys, folder));
    await waitFor(() => store.getState().log.some((l) => l.type === 'chat' && l.text === 'hey! just pushed my API notes'), 5000);
    expect(store.getState().peers.find((p) => p.name === 'bob')?.usage?.fiveHour?.pct).toBe(64);
    me.submit('@claude:bob thoughts on auth?');
    await waitFor(() => store.getState().log.some((l) => l.type === 'agent' && l.status === 'done'), 8000);
  }, 15000);
});
