import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { FactoryFeed } from '../src/factory/feed.js';
import { FactoryLink } from '../src/factory/member-link.js';
import { type DaemonFrame, encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import type { MessageSocket } from '../src/net/transport.js';
import { applyEvents, diffView } from '../src/shared/factory-events.js';
import type { FactoryItem, FactoryView } from '../src/shared/factory.js';
import { demoFactory } from '../src/machines/demo.js';
import { useFactoryNet } from './factory-net.js';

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
