import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceKeys, hex, kindOf, newSeed, roleOf, verifyCert, verifyRoster } from '../src/companion/device-crypto.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import type { DeviceCert, DeviceRoster } from '../src/companion/protocol.js';
import { Machines } from '../src/machines/machines.js';
import { type Identity, generateIdentity } from '../src/net/crypto.js';

/** Peers (BLG-1334): apps of yours that drive your other devices and are driven by them. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-peers-'));
  dirs.push(d);
  return d;
};

/** One install of Beluga, never started (no node, no dialing): its own identity and device keys. */
function install(name: string, identity: Identity = generateIdentity()) {
  const dir = tmp();
  const keys = deviceKeys(newSeed());
  const machines = new Machines({
    dir,
    identity,
    keys,
    devices: new DeviceBook(path.join(dir, 'devices.json')),
    node: () => Promise.reject(new Error('no network in this test')),
    address: () => hex(keys.link.publicKey),
    relayUrl: () => undefined,
    name: () => name,
    version: '0.0.0-test',
    platform: 'macos',
    removePhone: () => undefined,
  });
  return { name, identity, keys, machines };
}
type Install = ReturnType<typeof install>;

/** The holder of your identity signs `other` into its set, and `other` keeps that set (as a pairing leaves it). */
function signIn(holder: Install, other: Install, kind: 'peer' | 'computer' | 'app'): DeviceCert {
  const k = other.keys;
  const cert = holder.machines.set.issue(
    { device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: other.name, platform: kind === 'computer' ? 'linux' : 'macos', role: kind === 'computer' ? 'computer' : 'app' },
    { peer: kind === 'peer' },
  );
  const roster = holder.machines.set.add(cert);
  if (kind !== 'app') other.machines.set.joined(cert, roster);
  return cert;
}

/** Where `at` keeps `cert`'s device in its book (an address it can dial). */
const remember = (at: Install, cert: DeviceCert, name = cert.name): void => {
  at.machines.book.add({ cert, address: cert.link, relays: [], name, pairedAt: 1, lastSeen: 1 });
};

/** What an install from before peers reads of a certificate: zod drops the fields it doesn't know. */
const asOlder = ({ peer: _p, peerSig: _s, ...rest }: DeviceCert): DeviceCert => rest;

/** You: a peer that holds your identity, a second peer, a headless computer and a plain app. */
function yourDevices() {
  const a = install('Studio Mac');
  a.machines.set.appCert('Studio Mac', 'macos', { peer: true });
  const b = install('MacBook Air');
  const c = install('build-box');
  const d = install('Old Mac');
  const certB = signIn(a, b, 'peer');
  const certC = signIn(a, c, 'computer');
  const certD = signIn(a, d, 'app');
  // The others take the newest set (with every device in it).
  for (const x of [b, c]) x.machines.set.merge(a.machines.set.syncFrame());
  const certA = a.machines.set.self()!;
  return { a, b, c, d, certA, certB, certC, certD };
}

describe('a peer certificate', () => {
  it('verifies, and an older install reads it as an app that still verifies', () => {
    const { certA, certB, a } = yourDevices();
    for (const cert of [certA, certB]) {
      expect(verifyCert(cert)).toBe(true);
      expect(kindOf(cert)).toBe('peer');
      expect(roleOf(cert)).toBe('app');
      const older = asOlder(cert);
      expect(verifyCert(older)).toBe(true);
      expect(kindOf(older)).toBe('app');
    }
    // The set as a whole too: an older computer checks the same bytes once it has dropped the flags.
    const roster = a.machines.set.roster()!;
    expect(verifyRoster(roster)).toBe(true);
    const olderRoster: DeviceRoster = { ...roster, devices: roster.devices.map(asOlder) };
    expect(verifyRoster(olderRoster)).toBe(true);
  });

  it('can’t be forged: a flag without its signature, one moved to another device, or on a computer', () => {
    const { certB, certC, certD } = yourDevices();
    expect(verifyCert({ ...certD, peer: true })).toBe(false);
    expect(verifyCert({ ...certD, peer: true, peerSig: certB.peerSig! })).toBe(false);
    expect(verifyCert({ ...certB, peerSig: certB.sig })).toBe(false);
    expect(verifyCert({ ...certC, peer: true, peerSig: certB.peerSig! })).toBe(false);
    const { a } = yourDevices();
    const k = deviceKeys(newSeed());
    expect(() => a.machines.set.issue({ device: hex(k.device.publicKey), link: hex(k.link.publicKey), box: hex(k.box.publicKey), name: 'x', platform: 'linux', role: 'computer' }, { peer: true })).toThrow(/peer/);
  });

  it('stays a peer when its app certificate is made again', () => {
    const { a, certA } = yourDevices();
    expect(a.machines.set.appCert('Studio Mac', 'macos')).toBe(certA);
    const renamed = a.machines.set.appCert('Studio', 'macos');
    expect(kindOf(renamed)).toBe('peer');
  });
});

describe('peers are admitted both ways', () => {
  it('a peer admits another peer and a plain app as drivers, and is admitted by them', () => {
    const { a, b, d, certA, certB, certD } = yourDevices();
    expect(a.machines.admit(certB.link)?.device).toBe(certB.device);
    expect(a.machines.mayDrive(certB)).toBe(true);
    expect(a.machines.mayDrive(certD)).toBe(true);
    expect(b.machines.admit(certA.link)?.device).toBe(certA.device);
    expect(b.machines.mayDrive(certA)).toBe(true);
    expect(b.machines.isApp()).toBe(true);
    remember(b, certA);
    expect(b.machines.drives(b.machines.book.get(deviceId(certA))!)).toBe(true);
    // A plain app drives, but is not driven.
    expect(d.machines.mayDrive(certA)).toBe(false);
  });

  it('a computer admits peers as it admits apps, and is refused as a driver everywhere', () => {
    const { a, b, c, certA, certB, certC } = yourDevices();
    expect(c.machines.mayDrive(certA)).toBe(true);
    expect(c.machines.mayDrive(certB)).toBe(true);
    expect(a.machines.admit(certC.link)?.device).toBe(certC.device);
    expect(a.machines.mayDrive(certC)).toBe(false);
    expect(b.machines.mayDrive(certC)).toBe(false);
    // An older computer reads the peer as an app: it lets it drive as before.
    expect(c.machines.mayDrive(asOlder(certB))).toBe(true);
  });

  it('never admits itself', () => {
    const { a, certA } = yourDevices();
    expect(a.machines.admit(certA.link)).toBeUndefined();
    expect(a.machines.mayDrive(certA)).toBe(false);
  });

  it('a forgotten peer is cut off both ways', () => {
    const { a, b, certA, certB } = yourDevices();
    remember(a, certB);
    remember(b, certA);
    a.machines.forget(deviceId(certB));
    // Here at once: not admitted, not driven, gone from the list.
    expect(a.machines.admit(certB.link)).toBeUndefined();
    expect(a.machines.mayDrive(certB)).toBe(false);
    expect(a.machines.list().map((m) => m.name)).not.toContain('MacBook Air');
    // There once it hears: it neither drives nor admits the others.
    b.machines.set.merge(a.machines.set.syncFrame());
    expect(b.machines.set.isPeer).toBe(false);
    expect(b.machines.isApp()).toBe(false);
    expect(b.machines.mayDrive(certA)).toBe(false);
    expect(b.machines.drives({ cert: certA, address: certA.link, relays: [], name: 'Studio Mac', pairedAt: 1 })).toBe(false);
  });
});

describe('Machines.list on a peer', () => {
  it('names the other peers and the computers, never itself or a plain app', () => {
    const { a, b, certA, certB, certC, certD } = yourDevices();
    for (const cert of [certA, certB, certC, certD]) remember(a, cert);
    const listed = a.machines.list();
    expect(listed.map((m) => m.name).sort()).toEqual(['MacBook Air', 'build-box']);
    expect(listed.find((m) => m.name === 'MacBook Air')?.peer).toBe(true);
    expect(listed.find((m) => m.name === 'build-box')?.peer).toBeUndefined();
    // And the same on the other peer.
    for (const cert of [certA, certB, certC]) remember(b, cert);
    expect(b.machines.list().map((m) => m.name).sort()).toEqual(['Studio Mac', 'build-box']);
  });
});
