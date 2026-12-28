import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dmConversation } from '../../src/net/mesh/views.js';
import { type Crowd, befriend, crowd, settle } from './helpers.js';

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe('direct messages', () => {
  it('wait in the outbox for an offline friend and arrive when they come back', async () => {
    const cat = await net.add('cat');
    const dan = await net.add('dan');
    await befriend(cat, dan);
    await dan.stop();
    await settle(() => cat.friend(dan.identity.peerId)?.online === false);
    const sent = cat.mesh.sendDm(dan.identity.peerId, 'see this when you are back');
    expect(sent).toMatchObject({ mine: true, status: 'waiting', conversation: dmConversation(dan.identity.peerId) });
    cat.mesh.sendDm(dan.identity.peerId, 'and this');
    // Even across a restart of the sender.
    await cat.stop();
    await cat.start();
    await dan.start();
    await settle(() => dan.mesh.dmHistory(cat.identity.peerId).length === 2);
    expect(dan.mesh.dmHistory(cat.identity.peerId).map((m) => m.text)).toEqual(['see this when you are back', 'and this']);
    await settle(() => cat.mesh.dmHistory(dan.identity.peerId).every((m) => m.status === 'delivered'));
    // Unread until read.
    expect(dan.friend(cat.identity.peerId)?.unread).toBe(2);
    dan.mesh.markRead(dmConversation(cat.identity.peerId));
    expect(dan.friend(cat.identity.peerId)?.unread).toBe(0);
    expect(dan.friend(cat.identity.peerId)?.last?.text).toBe('and this');
    // Delivered once, even though both sides reconnect again.
    await dan.stop();
    await dan.start();
    await settle(() => dan.friend(cat.identity.peerId)?.online);
    expect(dan.mesh.dmHistory(cat.identity.peerId)).toHaveLength(2);
  }, 60_000);
});
