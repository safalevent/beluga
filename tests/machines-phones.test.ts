import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import DHT from 'hyperdht';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pairDevice } from '../src/companion/client.js';
import { deviceKeys, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { type DeviceCert } from '../src/companion/protocol.js';
import { Store, initialState } from '../src/core/store.js';
import type { MachineRecord } from '../src/machines/book.js';
import { Machines } from '../src/machines/machines.js';
import { namedPhones, phoneComputers, setPhoneRecord } from '../src/machines/phones.js';
import { generateIdentity } from '../src/net/crypto.js';
import { waitFor } from './helpers.js';

/**
 * Your phone reaches your computers by itself (BLG-809): your Mac tells it where each one is, and
 * each computer lets in the phones of your device set with the phone's limits. With the Mac off,
 * the phone still links to each computer, and a computer added later shows up without pairing again.
 */

const hex = (c: string, n = 64): string => c.repeat(n);
const cert = (over: Partial<DeviceCert>): DeviceCert => ({ v: 1, owner: 'me', ownerKey: 'k', device: hex('a'), link: hex('b'), box: hex('c'), name: 'x', platform: 'linux', issuedAt: 1, sig: 's', ...over });
const record = (over: Partial<MachineRecord> & { cert: DeviceCert }): MachineRecord => ({ address: hex('f'), relays: [], name: 'mini', pairedAt: 1, ...over });

describe('what a phone hears of your computers', () => {
  it('lists only computers, with where to dial each, their look as last heard, and your Always On', () => {
    const mini = cert({ device: hex('1'), role: 'computer' });
    const app = cert({ device: hex('2'), role: 'app', platform: 'macos' });
    const list = phoneComputers(
      [record({ cert: mini, relays: ['wss://relay.example/r/1'], icon: 'server', lastSeen: 50 }), record({ cert: app, name: 'MacBook' })],
      { alwaysOn: deviceId(mini), look: () => ({ name: 'Mac mini' }) },
    );
    expect(list).toEqual([{ id: deviceId(mini), name: 'Mac mini', icon: 'server', platform: 'linux', address: hex('f'), relays: ['wss://relay.example/r/1'], lastSeen: 50, alwaysOn: true }]);
  });

  it('names the phones paired here first, then your set’s, never an app or a computer', () => {
    const here = cert({ link: hex('1') });
    const elsewhere = cert({ link: hex('2'), device: hex('9') });
    const computer = cert({ link: hex('3'), role: 'computer' });
    expect(namedPhones([here], [elsewhere, here, computer])).toEqual([hex('1', 16), hex('2', 16)]);
    expect(setPhoneRecord(computer)).toBeUndefined();
  });
});

let testnet: Testnet;
const cleanup: Array<() => Promise<void> | void> = [];
beforeAll(async () => {
  testnet = await createTestnet(3);
}, 30_000);
afterAll(async () => {
  await testnet.destroy();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** One install as the daemon runs it: a companion host and its device set beside it. */
async function install(name: string, opts: { tellsFriends?: boolean } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-phones-'));
  const identity = generateIdentity();
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const calls: Array<{ client: string; method: string }> = [];
  let host!: CompanionHost;
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
    name: () => name,
    version: '0.9.0',
    platform: name === 'MacBook' ? 'macos' : 'linux',
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    retryMs: 300,
    pollMs: 60_000,
  });
  host = new CompanionHost({
    identity,
    store,
    devices,
    call: async (client, method) => {
      calls.push({ client, method });
      return { ok: true, value: `${name} did ${method}` };
    },
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
    ...(opts.tellsFriends !== undefined ? { tellsFriends: () => opts.tellsFriends! } : {}),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await machines.stop();
    await host.stop();
  };
  cleanup.push(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { dir, identity, host, machines, devices, store, calls, stop };
}
type Install = Awaited<ReturnType<typeof install>>;
