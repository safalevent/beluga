import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { generateIdentity } from '../../src/net/crypto.js';
import { type NetworkService, attachNetwork, launchNetwork, networkEnabled, startNetwork } from '../../src/core/network.js';
import { Store, initialState } from '../../src/core/store.js';
import type { Session } from '../../src/core/session.js';
import { FAST } from './helpers.js';

let testnet: Testnet;
const services: NetworkService[] = [];
beforeAll(async () => {
  testnet = await createTestnet(3, { host: '127.0.0.1' });
}, 30_000);
afterEach(async () => {
  for (const s of services.splice(0)) await s.stop();
});
afterAll(async () => {
  await testnet?.destroy();
});

/** A daemon's worth of network: a store, the service, and a session object the API handlers use. */
async function person(name: string): Promise<{ store: Store; service: NetworkService; session: Session; dir: string }> {
  const store = new Store(initialState('room'));
  const dir = mkdtempSync(path.join(os.tmpdir(), `klaud-net-${name}-`));
  const service = await startNetwork({ store, identity: generateIdentity(), name, dir, bootstrap: testnet.bootstrap, host: '127.0.0.1', timing: FAST });
  services.push(service);
  const session = { store } as unknown as Session;
  attachNetwork(session, service);
  return { store, service, session, dir };
}

describe('the network as a core service', () => {

  it('runs once per computer, and only when turned on', async () => {
    const ann = await person('ann2');
    await expect(startNetwork({ store: ann.store, identity: generateIdentity(), name: 'x', dir: ann.dir, bootstrap: testnet.bootstrap, host: '127.0.0.1' })).rejects.toThrow(/already on the network/);
    const before = process.env.KLAUD_NETWORK;
    try {
      delete process.env.KLAUD_NETWORK;
      expect(networkEnabled({})).toBe(false);
      expect(networkEnabled({ network: true })).toBe(true);
      process.env.KLAUD_NETWORK = '1';
      expect(networkEnabled({})).toBe(true);
      process.env.KLAUD_NETWORK = '0';
      expect(networkEnabled({ network: true })).toBe(false);
      const stop = launchNetwork({ session: {}, store: ann.store, identity: generateIdentity(), name: 'x', dir: ann.dir, demo: false, warn: () => undefined }, { network: true });
      await stop();
    } finally {
      if (before === undefined) delete process.env.KLAUD_NETWORK;
      else process.env.KLAUD_NETWORK = before;
    }
  }, 30_000);
});

describe('a lock left by a Beluga that ended', () => {
  it('starts although another program has its process number now (BLG-1771)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-net-stale-'));
    const widget = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
    const start = (): Promise<NetworkService> => startNetwork({ store: new Store(initialState('room')), identity: generateIdentity(), name: 'x', dir, bootstrap: testnet.bootstrap, host: '127.0.0.1', timing: FAST });
    try {
      const file = path.join(dir, 'network.lock');
      writeFileSync(file, `${widget.pid}\n`);
      // It ran before the lock was written: it may well hold it.
      await expect(start()).rejects.toThrow(/already on the network/);
      const lastNight = new Date(Date.now() - 12 * 3_600_000);
      utimesSync(file, lastNight, lastNight);
      services.push(await start());
      expect(readFileSync(file, 'utf8').trim()).toBe(String(process.pid));
    } finally {
      widget.kill('SIGKILL');
    }
  }, 30_000);
});
