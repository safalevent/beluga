import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { FactoryFeed } from '../src/factory/feed.js';
import { FactoryLink } from '../src/factory/member-link.js';
import { type DaemonFrame, encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import type { MessageSocket } from '../src/net/transport.js';
import { applyEvents, diffView } from '../src/shared/factory-events.js';
import type { FactoryItem, FactoryView } from '../src/shared/factory.js';
import { demoFactory } from '../src/machines/demo.js';
import { deviceId } from '../src/companion/devices.js';
import { launchTriage } from '../src/core/triage/launch.js';
import { NO_SORTING } from '../src/shared/sorting.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * One link per factory (BLG-1640): the member daemon makes every call over one link, the factory
 * pushes its changes as versioned batches on it, and a gap asks for one snapshot.
 */

const base = (): FactoryView => demoFactory(0);
const asker = { kind: 'member', id: 'peer-a', name: 'A' } as const;

describe('a factory view as change events', () => {
  it('sends only what changed, and applying it gives the new view', () => {
    const before = base();
    const [first, ...rest] = before.items as [FactoryItem, ...FactoryItem[]];
    const after: FactoryView = { ...before, name: 'renamed', load: before.load + 0.01, items: [...rest, { ...first, owned: { ...first.owned, access: 'private' as const } }].slice(1) };
    const events = diffView(before, after);
    // The load moved too little to tell anyone; the name and the items did.
    expect(events.some((e) => e.k === 'set' && e.key === 'load')).toBe(false);
    expect(events).toContainEqual({ k: 'set', key: 'name', value: 'renamed' });
    const applied = applyEvents(before, events);
    expect(applied.name).toBe('renamed');
    expect(new Set(applied.items.map((i) => i.item.id))).toEqual(new Set(after.items.map((i) => i.item.id)));
    expect(diffView(after, after)).toEqual([]);
  });
});

describe('the factory’s feed', () => {
  it('sends a burst of 20 changes as one batch, and nothing when nothing changed', async () => {
    vi.useFakeTimers();
    try {
      let view = base();
      const sent: DaemonFrame[] = [];
      const feed = new FactoryFeed({ viewFor: () => view, batchMs: 75 });
      feed.add('link-1', asker, (f) => sent.push(f));
      expect(sent.map((f) => f.t)).toEqual(['factory_snapshot']);
      for (let i = 0; i < 20; i++) {
        view = { ...view, name: `name ${i}` };
        feed.changed();
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(sent.map((f) => f.t)).toEqual(['factory_snapshot', 'factory_events']);
      expect(sent[1]).toMatchObject({ v: 1, events: [{ k: 'set', key: 'name', value: 'name 19' }] });
      // The same state again: not sent twice.
      feed.changed();
      await vi.advanceTimersByTimeAsync(100);
      expect(sent).toHaveLength(2);
      feed.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A link's far end in memory: what the member sent, and frames pushed to it. */
function fakeFactory() {
  const sent: ReturnType<typeof parseClientFrame>[] = [];
  const socket = Object.assign(new EventEmitter(), {
    isOpen: true,
    send: (text: string) => void sent.push(parseClientFrame(text)),
    close: () => {
      socket.isOpen = false;
      socket.emit('close', 1000, '');
    },
    terminate: () => socket.close(),
    ping: () => undefined,
  });
  const push = (frame: DaemonFrame): void => void socket.emit('message', encodeFrame(frame));
  return { socket: socket as unknown as MessageSocket, sent, push };
}

describe('a member’s link', () => {
  it('asks for one snapshot when a version is missing, and applies batches in order', async () => {
    const far = fakeFactory();
    const views: FactoryView[] = [];
    const link = new FactoryLink({ open: async () => far.socket, version: '0.9.0', onView: (v) => void (v && views.push(v)) });
    const ready = link.ready();
    await vi.waitFor(() => expect(far.sent[0]).toMatchObject({ t: 'hello', feed: 'factory' }));
    far.push({ t: 'welcome', clientId: 'c', version: '0.9.0', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 });
    await Promise.resolve();
    far.push({ t: 'factory_snapshot', v: 0, view: base() });
    await ready;
    far.push({ t: 'factory_events', v: 1, events: [{ k: 'set', key: 'name', value: 'one' }] });
    expect(link.view()?.name).toBe('one');
    // Version 2 is lost: 3 and 4 ask for one snapshot, not two, and change nothing.
    far.push({ t: 'factory_events', v: 3, events: [{ k: 'set', key: 'name', value: 'three' }] });
    far.push({ t: 'factory_events', v: 4, events: [{ k: 'set', key: 'name', value: 'four' }] });
    expect(far.sent.filter((f) => f?.t === 'factory_resync')).toHaveLength(1);
    expect(link.view()?.name).toBe('one');
    far.push({ t: 'factory_snapshot', v: 4, view: { ...base(), name: 'four' } });
    far.push({ t: 'factory_events', v: 5, events: [{ k: 'set', key: 'name', value: 'five' }] });
    expect(link.view()?.name).toBe('five');
    expect(link.stats).toMatchObject({ links: 1, snapshots: 2, batches: 2, resyncs: 1 });
    link.close();
  });
});

const net = useFactoryNet();
const TOKEN = 't'.repeat(32);
const WA = 'wt-aaaaaaaa-aaa';

describe('one link per factory on a test network', () => {
  it('carries every call from two screens on one link, and another member sees an access change in under 2 s', async () => {
    const box = await net.install('build-box', { factory: true });
    const alice = await net.install('Alice');
    const bob = await net.install('Bob');
    await alice.machines.joinFactory((await box.factory!.invite()).link);
    await bob.machines.joinFactory((await box.factory!.invite()).code);
    const fid = box.machines.factoryAbout().id;
    const record = alice.machines.factories()[0]!;
    const chat = { id: WA, name: 'Fix the login', kind: 'chat', askedBy: { kind: 'member', id: alice.identity.peerId, name: 'Alice' }, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [chat] }] } as never);
    const bobSees = () => bob.store.getState().factories[0]?.items.find((i) => i.item.id === WA);
    await waitFor(() => bobSees()?.owned.access === 'open', 20_000);

    // Two screens of Alice's own app, each calling the factory through her daemon.
    const screen = async () => {
      const c = await SocketClient.connect({ url: `ws://127.0.0.1:${alice.port}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
      net.cleanup(() => c.close());
      return c;
    };
    const [one, two] = await Promise.all([screen(), screen()]);
    const ref = { kind: 'chat' as const, id: WA };
    for (let i = 0; i < 5; i++) {
      await one.call('factory.access.set', fid, ref, i % 2 ? 'open' : 'claimed');
      await two.call('factory.access.set', fid, ref, i % 2 ? 'claimed' : 'open');
    }
    // Open now: Bob's view follows by itself.
    await waitFor(() => bobSees()?.owned.access === 'open', 5_000);

    const t0 = Date.now();
    await one.call('factory.access.set', fid, ref, 'claimed');
    await waitFor(() => bobSees()?.owned.access === 'claimed', 5_000);
    expect(Date.now() - t0).toBeLessThan(2_000);

    // Alice sorts her chats, Bob doesn't: the factory keeps each one's choice, for their own chats.
    const sorting = { chatCategories: true, settleOnMerge: true, settleIdleDays: 7, archiveSettledDays: 0 };
    await one.call('factory.sorting.set', fid, sorting);
    await bob.machines.callFactory(deviceId(bob.machines.factories()[0]!.cert), 'factory.sorting.set', [fid, NO_SORTING]);
    expect(box.factory!.policy.sorter!(WA)).toEqual({ peer: alice.identity.peerId, sorting });
    expect(box.factory!.sorting.of(bob.identity.peerId)).toEqual(NO_SORTING);

    const stats = alice.machines.factoryLinkStats(deviceId(record.cert))!;
    expect(stats.links).toBe(1);
    expect(stats.calls).toBeGreaterThanOrEqual(11);
    expect(bob.machines.factoryLinkStats(deviceId(bob.machines.factories()[0]!.cert))!.links).toBe(1);
  }, 120_000);

  it('a member let in to a private chat gets it, and sorts it for themselves alone', async () => {
    const { box, alice, bob, screenA, screenB, fid } = await net.factoryWithTwo();
    net.cleanup(launchTriage({ session: box.session as never, store: box.store, demo: true, factory: true }));
    const chat = { id: WA, name: 'Fix the login', kind: 'chat', askedBy: { kind: 'member', id: alice.identity.peerId, name: 'Alice' }, path: '/tmp/x', projectRoot: '/tmp', createdAt: Date.now() + 1_000, projectId: 'p1', external: false };
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: [chat] }] } as never);
    const on = (screen: SocketClient) => screen.store.getState();
    const has = (screen: SocketClient): boolean => on(screen).projects.some((p) => p.workspaces.some((w) => w.id === WA));
    const CH = `ws:${WA}`;
    const ref = { kind: 'chat' as const, id: WA };
    await waitFor(() => has(screenA), 10_000);
    expect(has(screenB)).toBe(false);

    await screenA.call('factory.access.set', fid, ref, 'private', [bob.identity.peerId]);
    await waitFor(() => has(screenB) && on(screenB).triage[CH] !== undefined, 10_000);
    const before = on(screenA).triage[CH];
    await screenB.call('triage.settle', CH);
    await waitFor(() => on(screenB).triage[CH]?.settled !== undefined, 10_000);
    // Alice's own comes after his: hers would show his by now.
    await screenA.call('triage.snooze', CH, Date.now() + 3_600_000);
    await waitFor(() => on(screenA).triage[CH]?.snoozed !== undefined, 10_000);
    expect(on(screenA).triage[CH]).toMatchObject(before!);
    expect([on(screenA).triage[CH]?.settled, on(screenB).triage[CH]?.snoozed]).toEqual([undefined, undefined]);
    expect(JSON.stringify(on(screenA).guestTriage)).toBe('{}');

    await screenA.call('factory.access.set', fid, ref, 'private', []);
    expect(box.store.getState().guestTriage).toEqual({});
    await expect(screenB.call('triage.settle', CH)).rejects.toThrow();
  }, 120_000);
});
