import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { networkSwitch } from '../src/core/network.js';
import { Store, initialState } from '../src/core/store.js';
import { notTheAccount } from '../src/machines/identity-load.js';
import { generateIdentity } from '../src/net/crypto.js';

/**
 * One person, one identity on the friends network (BLG-1471). A network change drops links and
 * brings them back on new sockets: friends still know you by the same peer id and name, and
 * messages sent on either side of the change arrive. A computer of yours that holds a key of its
 * own (a stand-in left from before, or one kept from before it joined) never goes online as a new you.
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
    expect(notTheAccount(dir, standIn.peerId)).toBeDefined();
    // The owner pinned when your identity left this computer counts first.
    deviceSet(dir, { v: 1, owner: { peerId: account.peerId, key: account.publicKey }, roster: { owner: standIn.peerId } });
    expect(notTheAccount(dir, standIn.peerId)).toBeDefined();
  });

  it('the network switch never starts on a stand-in key', async () => {
    const dir = tmp();
    const account = generateIdentity();
    deviceSet(dir, { v: 1, roster: { owner: account.peerId } });
    const warned: string[] = [];
    const store = new Store(initialState('room'));
    const sw = networkSwitch({ session: {}, store, identity: generateIdentity(), name: 'Theo-m', dir, demo: false, warn: (t) => warned.push(t) }, {});
    await expect(sw.set(true)).rejects.toThrow();
    // Off on purpose, said where you turn it on (BLG-1486), not as a warning at every start.
    expect(warned).toEqual([]);
    await sw.stop();
  });
});
