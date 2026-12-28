import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAwakeClock } from '../../src/core/awake-clock.js';
import { type CallLinks, CallService } from '../../src/core/calls/service.js';
import { MeshLink } from '../../src/net/mesh/link.js';
import { NetWatch } from '../../src/net/mesh/net-watch.js';
import type { MessageSocket } from '../../src/net/transport.js';
import { type CallsView, GONE_MS, HEARTBEAT_MS } from '../../src/shared/calls.js';

/**
 * A stall of the engine is not the computer's sleep: after a sleep it links up again, after a
 * stall it keeps its links and calls, and reads what waited. The worker's count tells them apart.
 */

let awake = 0;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  // Near the end of 32 bits: the count wraps around.
  awake = 2 ** 31 - 5_000;
  setAwakeClock(() => awake | 0);
});
afterEach(() => {
  setAwakeClock(undefined);
  vi.useRealTimers();
});

/** Time goes by with everything running. */
function run(ms: number): void {
  for (let left = ms; left > 0; left -= 50) {
    awake += 50;
    vi.advanceTimersByTime(50);
  }
}
/** Nothing on the main thread runs for `ms`; the worker does, unless the computer sleeps. */
function freeze(ms: number, why: 'stall' | 'sleep'): void {
  vi.setSystemTime(Date.now() + ms);
  if (why === 'stall') awake += ms;
}

describe('the network watch', () => {
  const rig = () => {
    const kicks: string[] = [];
    const log: string[] = [];
    const watch = new NetWatch({ tickMs: 5_000, checkAfterMs: 45_000, stuckMs: 180_000, maxStuckMs: 1_800_000, fingerprint: () => 'en0', isolated: () => false, kick: (why) => kicks.push(why), renew: async () => undefined, log: (line) => log.push(line) });
    watch.start();
    run(10_000);
    return { kicks, log, watch };
  };

  it('logs a 15 s stall as a stall, and links nobody up again', () => {
    const r = rig();
    freeze(15_000, 'stall');
    run(10_000);
    expect(r.kicks).toEqual([]);
    expect(r.log).toHaveLength(1);
    expect(r.log[0]).toMatch(/stalled for 1\d s/);
    r.watch.stop();
  });

  it('links up again after a real sleep, and when nothing counts the time', () => {
    const r = rig();
    freeze(60_000, 'sleep');
    run(10_000);
    expect(r.kicks).toEqual(['the computer woke']);
    setAwakeClock(undefined);
    run(10_000);
    freeze(60_000, 'stall');
    run(10_000);
    expect(r.kicks).toHaveLength(2);
    r.watch.stop();
  });
});

describe('a friend’s link', () => {
  class Socket extends EventEmitter implements MessageSocket {
    isOpen = true;
    pings = 0;
    send(): void {}
    close(code = 1000): void {
      this.isOpen = false;
      this.emit('close', code);
    }
    terminate(): void {
      this.close(1006);
    }
    ping(): void {
      this.pings++;
    }
  }
  const open = () => {
    const socket = new Socket();
    const link = new MeshLink('them', socket, true, 'direct', 10_000);
    run(9_000);
    socket.emit('pong');
    return { socket, link };
  };

  it('stays open after a stall of 35 s, and closes when they really are quiet after it', () => {
    const { socket, link } = open();
    freeze(35_000, 'stall');
    run(2_000);
    expect(link.isOpen).toBe(true);
    expect(socket.pings).toBeGreaterThan(0);
    run(45_000);
    expect(link.closedBecause).toBe('dropped');
  });

  it('closes after a sleep as long', () => {
    const { link } = open();
    freeze(35_000, 'sleep');
    run(2_000);
    expect(link.isOpen).toBe(false);
  });
});

describe('a call', () => {
  const inCall = () => {
    let view: CallsView = {};
    let hear: (from: string, p: unknown) => void = () => undefined;
    const links = { peerId: 'me', conversations: () => ['dm:bob'], shares: () => true, peopleIn: () => ['bob'], nameFor: () => 'Bob', sendCall: () => true, conversationOf: () => 'dm:bob', groupOf: () => undefined, confirmsRing: () => true, onCall: (fn: typeof hear) => ((hear = fn), () => undefined), onChange: () => () => undefined } as unknown as CallLinks;
    const calls = new CallService({ links, publish: (v) => (view = v), signal: () => undefined, ring: () => undefined, toast: () => undefined, client: () => 'mac-1' });
    const { id } = calls.start('dm:bob');
    const here = (): void => hear('bob', { k: 'here', call: id, startedBy: 'me', startedAt: Date.now(), state: { muted: false, sharing: false, joinedAt: Date.now() } });
    here();
    return { calls, people: () => view['dm:bob']?.people.length ?? 0 };
  };

  it('goes on after a stall of 35 s; without a word from them after it, they are out', () => {
    const c = inCall();
    run(HEARTBEAT_MS - 1_000);
    freeze(35_000, 'stall');
    run(2_000);
    expect(c.people()).toBe(2);
    run(GONE_MS + HEARTBEAT_MS);
    expect(c.people()).toBe(0);
    c.calls.stop();
  });

  it('ends after a sleep as long', () => {
    const c = inCall();
    run(HEARTBEAT_MS - 1_000);
    freeze(35_000, 'sleep');
    run(2_000);
    expect(c.people()).toBe(0);
    c.calls.stop();
  });
});
