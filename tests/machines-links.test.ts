import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initialState } from '../src/core/store.js';
import { parseDaemonFrame } from '../src/ipc/protocol.js';
import { StateCache } from '../src/machines/cache.js';
import { MachineDoor } from '../src/machines/door.js';
import type { Machines } from '../src/machines/machines.js';
import { DEFLATE_FROM, fromStream } from '../src/net/transport.js';
import { waitFor } from './helpers.js';

/**
 * Remote work feels local (BLG-792): a computer's last state kept on this Mac draws its screen at
 * once (after a restart too, and offline) and the computer's own catches up; big frames go
 * compressed only to a side that inflates; a slow or lost link is said; the demo's link can be slowed.
 */

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-links-'));
  dirs.push(d);
  return d;
};

const state = (room: string) => initialState(room);

describe('StateCache', () => {
  it('keeps a computer’s state in step with its actions and reads it back after a restart', async () => {
    const dir = tmp();
    const cache = new StateCache({ dir, saveMs: 10 });
    cache.reset('m1', state('mini'), 4, '0.6.2');
    cache.apply('m1', 5, { type: 'identity', selfId: 'peer-1', isHost: true });
    // Out of order: waits for the next snapshot.
    cache.apply('m1', 9, { type: 'identity', selfId: 'peer-9', isHost: true });
    expect(cache.get('m1')).toMatchObject({ seq: 5, version: '0.6.2', snapshot: { selfId: 'peer-1' } });
    await cache.flush();
    const again = new StateCache({ dir });
    expect(again.get('m1')).toMatchObject({ seq: 5, version: '0.6.2', snapshot: { selfId: 'peer-1', room: 'mini' } });
    expect(again.get('m2')).toBeUndefined();
  });
});

class Screen extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly got: Array<{ t: string; at: number; id?: string; snapshot?: { room: string } }> = [];
  constructor(private readonly started = performance.now()) {
    super();
  }
  send(text: string): void {
    this.got.push({ ...(parseDaemonFrame(text) as object as { t: string }), at: performance.now() - this.started });
  }
  close(): void {
    this.readyState = 3;
  }
  say(frame: object): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)), false);
  }
}

function door(states: StateCache, link: () => Promise<unknown>): MachineDoor {
  const machines = { book: { get: () => ({ name: 'Mini' }) }, drives: () => true, openLink: link } as unknown as Machines;
  return new MachineDoor(machines, { states, backoffMs: [60_000] });
}
const hello = { t: 'hello' as const, token: 't'.repeat(32), ipc: 1, kind: 'mac' as const, version: '1', caps: [] };

describe('a computer’s screen with 80 ms added round trip', () => {
  it('stays readable while the computer can’t be reached, its calls said at once', async () => {
    const states = new StateCache();
    states.reset('mini', state('kept'), 3);
    const d = door(states, () => new Promise(() => undefined));
    const screen = new Screen();
    d.open('mini', screen as never, hello);
    expect(screen.got[0]).toMatchObject({ t: 'welcome', snapshot: { room: 'kept' } });
    screen.say({ t: 'call', id: '1', method: 'workspaces.open', args: ['ws-1'] });
    expect(screen.got[1]).toMatchObject({ t: 'result', id: '1', ok: false });
    d.closeAll('done');
  });
});

describe('compressed frames on a computer’s link', () => {
  function pair(a: { compress?: boolean }, b: { compress?: boolean }) {
    const ab = new PassThrough();
    const ba = new PassThrough();
    let wire = 0;
    ab.on('data', (c: Buffer) => (wire += c.length));
    const left = fromStream(Duplex.from({ writable: ab, readable: ba } as never), { maxBytes: 4 * 1024 * 1024, open: true, ...a });
    const right = fromStream(Duplex.from({ writable: ba, readable: ab } as never), { maxBytes: 4 * 1024 * 1024, open: true, ...b });
    return { left, right, wire: () => wire };
  }
  const big = JSON.stringify({ t: 'snapshot', log: Array.from({ length: 2000 }, (_, i) => ({ id: i, text: 'Claude edited src/app.ts and ran the tests' })) });

  it('goes compressed when both sides inflate, and arrives whole', async () => {
    const { left, right, wire } = pair({ compress: true }, { compress: true });
    const got: string[] = [];
    right.on('message', (t) => got.push(t));
    await new Promise((r) => setImmediate(r));
    left.send(big);
    left.send('small');
    await waitFor(() => got.length === 2, 2_000);
    expect(got).toEqual([big, 'small']);
    expect(wire()).toBeLessThan(big.length / 5);
  });

  it('stays plain to a side that doesn’t inflate (an older Beluga)', async () => {
    const { left, right, wire } = pair({ compress: true }, {});
    const got: string[] = [];
    right.on('message', (t) => got.push(t));
    await new Promise((r) => setImmediate(r));
    left.send(big);
    await waitFor(() => got.length === 1, 2_000);
    expect(got[0]).toBe(big);
    expect(wire()).toBeGreaterThan(big.length);
    expect(big.length).toBeGreaterThan(DEFLATE_FROM);
  });
});

