import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FactoryLink } from '../src/factory/member-link.js';
import { type DaemonFrame, encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import type { MessageSocket } from '../src/net/transport.js';
import { demoFactory } from '../src/machines/demo.js';
import { OptimisticActions } from '../packages/mac/src/factory/item/optimistic.js';

/**
 * The factory link over time (BLG-1677): quiet when idle (a heartbeat that backs off, nothing else),
 * Reconnecting after a drop, actions made meanwhile sent once it's back, and a refused one taken back.
 */

type Sent = NonNullable<ReturnType<typeof parseClientFrame>>;

/** A factory in memory that answers pings and welcomes each new link; `calls` answers calls. */
function fakeFactory(calls: (method: string, args: readonly unknown[]) => { ok: boolean; value?: unknown; error?: string }) {
  const sent: Sent[] = [];
  const sockets: Array<MessageSocket & { emit: EventEmitter['emit'] }> = [];
  const open = async (): Promise<MessageSocket> => {
    const socket = Object.assign(new EventEmitter(), {
      isOpen: true,
      send: (text: string) => {
        const f = parseClientFrame(text);
        if (!f) return;
        sent.push(f);
        const reply = (frame: DaemonFrame): void => void queueMicrotask(() => socket.isOpen && socket.emit('message', encodeFrame(frame)));
        if (f.t === 'hello') {
          reply({ t: 'welcome', clientId: 'c', version: '0.9.0', ipc: 1, snapshot: {} as never, seq: 0, clients: 1 });
          reply({ t: 'factory_snapshot', v: 0, view: demoFactory(0) });
        }
        if (f.t === 'ping') reply({ t: 'pong', ...(f.id ? { id: f.id } : {}) });
        if (f.t === 'call') reply({ t: 'result', id: f.id, ...calls(f.method, f.args) });
      },
      close: (code = 1000) => {
        if (!socket.isOpen) return;
        socket.isOpen = false;
        socket.emit('close', code);
      },
      terminate: () => socket.close(1006),
      ping: () => undefined,
    });
    sockets.push(socket as never);
    return socket as unknown as MessageSocket;
  };
  return { open, sent, sockets };
}

describe('a member’s factory link over time', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows Reconnecting after a drop, sends an action made meanwhile once back, and takes back a refused one', async () => {
    const states: string[] = [];
    const far = fakeFactory((method) => (method === 'factory.access.set' ? { ok: true, value: { access: 'private' } } : { ok: false, error: 'That’s another member’s: only they or an admin can do that.' }));
    const link = new FactoryLink({ open: far.open, version: '0.9.0', onView: (_v, s) => void states.push(s), backoffMs: [1_000] });
    const ready = link.ready();
    await vi.advanceTimersByTimeAsync(0);
    await ready;

    // The link dies (the factory restarted, the network went).
    far.sockets[0]!.terminate();
    expect(states.at(-1)).toBe('reconnecting');
    expect(link.open).toBe(false);

    // Two actions while it's down, through the one helper: shown at once, waiting for the link.
    const errors: string[] = [];
    const actions = new OptimisticActions({ onError: (t) => void errors.push(t) });
    const view = demoFactory(0);
    const [mine, theirs] = view.items.filter((i) => i.item.kind === 'worktree' || i.item.kind === 'chat') as [(typeof view.items)[number], (typeof view.items)[number]];
    const kept = actions.run(view.id, { kind: 'access', id: mine.item.id, access: 'private' }, () => link.call('factory.access.set', [view.id, mine.item, 'private']));
    const refused = actions.run(view.id, { kind: 'drop', id: theirs.item.id }, () => link.call('factory.claim', [view.id, theirs.item]));
    expect(actions.all()).toHaveLength(2);
    expect(far.sent.filter((f) => f.t === 'call')).toEqual([]);

    // Linked again after the backoff: what waited goes, in order.
    await vi.advanceTimersByTimeAsync(1_300);
    expect(link.stats.links).toBe(2);
    expect(states.at(-1)).toBe('online');
    expect(far.sent.filter((f) => f.t === 'call').map((f) => (f as { method: string }).method)).toEqual(['factory.access.set', 'factory.claim']);
    expect(await kept).toEqual({ access: 'private' });
    expect(await refused).toBeUndefined();
    // The refused one is back as it was, and says why.
    expect(actions.overlay([view])[0]!.items.some((i) => i.item.id === theirs.item.id)).toBe(true);
    expect(errors).toEqual(['That’s another member’s: only they or an admin can do that.']);
    link.close();
  });

  it('sends a call that only reads again after a drop; one that changes something says it may have run (BLG-1724)', async () => {
    let silent = true;
    const far = fakeFactory(() => ({ ok: true, value: 'answer' }));
    const link = new FactoryLink({ open: far.open, version: '0.9.0', onView: () => undefined, backoffMs: [1_000] });
    const ready = link.ready();
    await vi.advanceTimersByTimeAsync(0);
    await ready;
    // Both reach the link, and it drops before either answer.
    const first = far.sockets[0]!;
    const send = first.send.bind(first);
    const lost: string[] = [];
    first.send = (text: string) => {
      const f = parseClientFrame(text);
      if (silent && f?.t === 'call') lost.push(f.method);
      else send(text);
    };
    const read = link.call('factory.queue.list', []);
    const change = link.call('factory.claim', []).catch((err: Error) => err.message);
    expect(lost).toEqual(['factory.queue.list', 'factory.claim']);
    silent = false;
    first.terminate();
    expect(await change).toMatch(/may have run there/);
    await vi.advanceTimersByTimeAsync(1_300);
    expect(await read).toBe('answer');
    expect(far.sent.filter((f) => f.t === 'call').map((f) => (f as { method: string }).method)).toEqual(['factory.queue.list']);
    link.close();
  });

  it('drops a link whose heartbeat goes unanswered (the Mac slept), and links again with a fresh snapshot', async () => {
    const far = fakeFactory(() => ({ ok: true }));
    const link = new FactoryLink({ open: far.open, version: '0.9.0', onView: () => undefined, backoffMs: [1_000] });
    const ready = link.ready();
    await vi.advanceTimersByTimeAsync(0);
    await ready;
    // The factory stops answering anything on this link.
    far.sockets[0]!.send = () => undefined;
    await vi.advanceTimersByTimeAsync(15_000 + 10_000 + 1_300);
    expect(link.stats).toMatchObject({ links: 2, snapshots: 2 });
    expect(link.open).toBe(true);
    link.close();
  });

  it('checks the link when the network changes: one that answers stays, a dead one goes in seconds, and one waiting links now', async () => {
    const states: string[] = [];
    const far = fakeFactory(() => ({ ok: true }));
    let away = false;
    const open = (): Promise<MessageSocket> => (away ? Promise.reject(new Error('Tailscale is off')) : far.open());
    const link = new FactoryLink({ open, version: '0.9.0', onView: (_v, s) => void states.push(s), backoffMs: [1_000, 30_000] });
    const ready = link.ready();
    await vi.advanceTimersByTimeAsync(0);
    await ready;
    link.check();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(link.stats.links).toBe(1);
    expect(link.open).toBe(true);

    // Tailscale goes off: nothing closes, nothing answers. Asked again meanwhile, the wait doesn't start over.
    away = true;
    far.sockets[0]!.send = () => undefined;
    link.check();
    await vi.advanceTimersByTimeAsync(2_000);
    link.check();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(states.at(-1)).toBe('reconnecting');

    // Back on while it waits out a long backoff: linked at once.
    await vi.advanceTimersByTimeAsync(2_000);
    away = false;
    link.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(link.open).toBe(true);
    expect(states.at(-1)).toBe('online');
    link.close();
  });
});
