import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import type { RelayTunnel } from '../src/companion/reach.js';
import { MemberBook } from '../src/factory/members.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { generateIdentity } from '../src/net/crypto.js';
import { meshKeys } from '../src/net/mesh/keys.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/**
 * Reaching a factory (BLG-1570): a member's phones come in as that member's, with the phone's limits
 * and the member's; a removed member's phone, or one forgotten, is refused. A join gets through the
 * factory's relay when the direct way is blocked, and a relay that changes what it carries breaks it.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('a member’s phones at the firewall', () => {
  it('lets in a phone in a live member’s newest roster, and not one forgotten or of a removed member', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-reach-'));
    dirs.push(dir);
    const identity = generateIdentity();
    const set = new DeviceSet({ file: path.join(dir, 'set.json'), keys: deviceKeys(newSeed()), identity });
    set.appCert('Mac', 'macos');
    const pk = deviceKeys(newSeed());
    const phone = set.issue({ device: hex(pk.device.publicKey), link: hex(pk.link.publicKey), box: hex(pk.box.publicKey), name: 'Pixel', platform: 'android', role: 'phone' });
    set.add(phone);
    const other = generateIdentity();
    const book = new MemberBook({ file: path.join(dir, 'members.json') });
    book.join((await meshKeys(identity)).card, 'Alice', 'admin', set.roster());
    book.join((await meshKeys(other)).card, 'Bob', 'admin');

    expect(book.admitPhone(phone.link)?.member.name).toBe('Alice');
    // A phone never passes as an app, nor an app as a phone.
    expect(book.admit(phone.link)).toBeUndefined();
    expect(book.admitPhone(set.self()!.link)).toBeUndefined();
    // Forgotten in her roster: refused.
    set.forget(phone.device);
    expect(book.takeRoster(identity.peerId, set.roster(), set.forgotten()).map((c) => c.device)).toEqual([phone.device]);
    expect(book.admitPhone(phone.link)).toBeUndefined();
    // Paired again (a newer certificate), then Alice removed: refused at once.
    const again = set.issue({ device: hex(pk.device.publicKey), link: hex(pk.link.publicKey), box: hex(pk.box.publicKey), name: 'Pixel', platform: 'android', role: 'phone' });
    set.add(again);
    book.takeRoster(identity.peerId, set.roster(), set.forgotten());
    expect(book.admitPhone(phone.link)?.cert.issuedAt).toBe(again.issuedAt);
    book.remove(other.peerId, identity.peerId);
    expect(book.admitPhone(phone.link)).toBeUndefined();
  }, 30_000);
});

const net = useFactoryNet();

describe('joining through the relay', () => {
  const tunnel: RelayTunnel = async (port) => ({ url: `ws://127.0.0.1:${port}/companion`, close: () => undefined });

  it('completes over the factory’s relay when the direct dial is blocked', async () => {
    const box = await net.install('build-box', { factory: true, relay: tunnel, refuseDirect: true });
    await waitFor(() => box.host.relayUrl(), 20_000);
    const invite = await box.factory!.invite();
    expect(invite.link).toContain('?r=');
    const alice = await net.install('Alice', { refuseDirect: true });
    expect(await alice.machines.joinFactory(invite.link)).toMatchObject({ kind: 'joined', role: 'admin' });
    // The door goes the same way afterwards.
    const screen = await net.screenOn(alice, alice.machines.factories()[0]!.cert.device.slice(0, 16));
    expect(screen.store.getDomain().room).toBe("build-box's room");
  }, 120_000);
});
