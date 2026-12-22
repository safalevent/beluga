import { describe, expect, it } from 'vitest';
import { deviceId } from '../src/companion/devices.js';
import { workView } from '../src/companion/views.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * The phone gets factory changes from the same link (BLG-1678): its Work view is built from the
 * member daemon's factories, which the factory pushes on its one link. No ask from the phone. A
 * factory action from the phone (it calls the daemon) shows at once, and goes back when refused.
 */

const net = useFactoryNet();
const WA = 'wt-aaaaaaaa-aaa';

describe('factory changes on the phone', () => {
  it('updates the phone’s view when access changes on the factory, without a phone ask', async () => {
    const { box, alice, bob, fid } = await net.factoryWithTwo();
    const asAlice: AskedBy = { kind: 'member', id: alice.identity.peerId, name: 'Alice' };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [{ id: WA, name: 'Fix the login', kind: 'chat', askedBy: asAlice, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false }] }] } as never);
    const onBobsPhone = () => workView(bob.store.getState()).factories?.[0]?.items.find((i) => i.id === WA);
    await waitFor(() => onBobsPhone()?.access === 'open', 10_000);
    const bobLink = () => bob.machines.factoryLinkStats(deviceId(bob.machines.factories()[0]!.cert))!;
    const callsBefore = bobLink().calls;

    // Alice makes it Claimed from her Mac: Bob's phone shows it, read-only for him, with nothing asked.
    const t0 = Date.now();
    await alice.machines.callFactory(deviceId(alice.machines.factories()[0]!.cert), 'factory.access.set', [fid, { kind: 'chat', id: WA }, 'claimed']);
    await waitFor(() => onBobsPhone()?.access === 'claimed', 5_000);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(onBobsPhone()).toMatchObject({ owner: 'Alice', readOnly: true });
    expect(bobLink().calls).toBe(callsBefore);

    // From Bob's phone (through his daemon), making it Open is refused (it's Alice's): shown at once, then back.
    const seen: string[] = [];
    const off = bob.store.subscribe(() => {
      const access = onBobsPhone()?.access;
      if (access && access !== seen.at(-1)) seen.push(access);
    });
    await expect(bob.machines.callFactory(deviceId(bob.machines.factories()[0]!.cert), 'factory.access.set', [fid, { kind: 'chat', id: WA }, 'open'])).rejects.toThrow();
    off();
    expect(seen).toEqual(['open', 'claimed']);
    expect(onBobsPhone()?.access).toBe('claimed');
  }, 120_000);
});
