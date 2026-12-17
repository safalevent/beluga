import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { networkSwitch } from '../src/core/network.js';
import { Store, initialState } from '../src/core/store.js';
import { notTheAccount } from '../src/machines/identity-load.js';
import { generateIdentity } from '../src/net/crypto.js';
import { type Crowd, befriend, crowd, settle } from './mesh/helpers.js';

/**
 * One person, one identity on the friends network (BLG-1471). A network change drops links and
 * brings them back on new sockets: friends still know you by the same peer id and name, and
 * messages sent on either side of the change arrive. A computer of yours that holds a key of its
 * own (a stand-in, a peer's device key) never goes online as a new you.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-one-id-'));
  dirs.push(d);
  return d;
};
const deviceSet = (dir: string, body: unknown): void => writeFileSync(path.join(dir, 'device-set.json'), JSON.stringify(body));

describe('only the account key goes online', () => {
  it("refuses a computer's own key, and lets the account's through", () => {
    const dir = tmp();
    const account = generateIdentity();
    const standIn = generateIdentity();
    // No device set yet (a new install): its own key is the account.
    expect(notTheAccount(dir, standIn.peerId)).toBeUndefined();
    deviceSet(dir, { v: 1, roster: { owner: account.peerId } });
    expect(notTheAccount(dir, account.peerId)).toBeUndefined();
    expect(notTheAccount(dir, standIn.peerId)).toMatch(/one of your devices/);
    // The owner pinned when your identity left this computer counts first.
    deviceSet(dir, { v: 1, owner: { peerId: account.peerId, key: account.publicKey }, roster: { owner: standIn.peerId } });
    expect(notTheAccount(dir, standIn.peerId)).toMatch(/one of your devices/);
  });

  it('the network switch never starts on a stand-in key', async () => {
    const dir = tmp();
    const account = generateIdentity();
    deviceSet(dir, { v: 1, roster: { owner: account.peerId } });
    const warned: string[] = [];
    const store = new Store(initialState('room'));
    const sw = networkSwitch({ session: {}, store, identity: generateIdentity(), name: 'Bran-m', dir, demo: false, warn: (t) => warned.push(t) }, {});
    await expect(sw.set(true)).rejects.toThrow(/one of your devices/);
    expect(warned.join('\n')).toMatch(/one of your devices/);
    await sw.stop();
  });
});

describe('a network change on either side', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  it('keeps one friend, by the same id and name, and every message arrives', async () => {
    const kayra = await net.add('Kayra');
    const bran = await net.add('Bran');
    await befriend(kayra, bran);
    const id = bran.identity.peerId;
    kayra.mesh.sendDm(id, 'before');
    await settle(() => bran.mesh.dmHistory(kayra.identity.peerId).some((m) => m.text === 'before'));

    // Bran's network goes away (hotspot to mobile data): a new node, new sockets, the same identity.
    await bran.stop();
    kayra.mesh.sendDm(id, 'while away');
    await bran.start();
    await settle(() => kayra.friend(id)?.online && bran.mesh.dmHistory(kayra.identity.peerId).some((m) => m.text === 'while away'));

    // Then Kayra's.
    await kayra.stop();
    await kayra.start();
    await settle(() => kayra.friend(id)?.online && bran.friend(kayra.identity.peerId)?.online);
    kayra.mesh.sendDm(id, 'after');
    bran.mesh.sendDm(kayra.identity.peerId, 'back at you');
    await settle(() => bran.mesh.dmHistory(kayra.identity.peerId).some((m) => m.text === 'after'));
    await settle(() => kayra.mesh.dmHistory(id).some((m) => m.text === 'back at you'));

    // Still one Bran, by the same id: no second identity, no name of anyone's making.
    const brans = kayra.mesh.summary().friends.filter((f) => f.name.toLowerCase().startsWith('bran'));
    expect(brans.map((f) => f.peerId)).toEqual([id]);
    // The name he sets wins, after the change too.
    bran.mesh.rename('Bran Orhan');
    await settle(() => kayra.friend(id)?.name === 'Bran Orhan');
    expect(kayra.mesh.dmHistory(id).map((m) => m.text)).toEqual(['before', 'while away', 'after', 'back at you']);
  }, 120_000);
});
