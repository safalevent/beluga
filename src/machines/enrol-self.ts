import path from 'node:path';
import { parkIdentity } from './identity-park.js';
import { z } from 'zod';
import { hex, kindOf, newSeed } from '../companion/device-crypto.js';
import { deviceId } from '../companion/devices.js';
import { companionKeyPair } from '../companion/host.js';
import type { DeviceCert, DeviceSetSync } from '../companion/protocol.js';
import { type Identity, generateIdentity, saveIdentity } from '../net/crypto.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { whereabouts, writeAlwaysOn } from './always-on-state.js';
import { MachineBook } from './book.js';
import { DeviceSet } from './controllers.js';
import { loadDeviceKeys } from './device-key.js';
import { BEFORE_ENROL_IDENTITY, IDENTITY_FILE, STANDBY_IDENTITY, readIdentityFile } from './identity-load.js';
import { TAKEOVER_MS, type Lease } from './lease.js';
import type { MachinePlatform } from './machines.js';

/**
 * An install that has your identity in hand becomes one more device of yours by itself (BLG-1335):
 * a copy of another Mac's Beluga (Migration Assistant), or one signed in with your account file.
 * No pairing step, since your identity signs everything a pairing would.
 *
 *  1. A fresh device key and companion seed: this install gets its own device id and address, so
 *     it never answers as the device it was copied from.
 *  2. Your identity signs a peer certificate for it, and the set is signed again with it. The install
 *     it was copied from is signed in as a peer too (it was an app), so the two drive each other.
 *  3. The install it was copied from goes in this one's book at the address this one had, so the
 *     first sync reaches it and it lists this one back (the sync's `reach`). Without a copy, the
 *     lease names the holder and where it is dialed.
 *  4. Your identity stays here as the standby copy. When another install holds a fresh lease (or,
 *     with no lease, another app of yours may run your network), this one never goes on the
 *     friends network itself: it shows yours through that one, as an app does with its Always On.
 *
 * Doing it twice changes nothing: `self-enrol.json` says which device key it made, on which hardware.
 */

export const ENROL_FILE = 'self-enrol.json';
const DEVICE_KEY = 'device-key.json';
const COMPANION_SEED = 'companion-seed.json';
const DEVICE_SET = 'device-set.json';
const MACHINES = 'machines.json';

const Enrolled = z.object({ v: z.literal(1), device: z.string().regex(/^[0-9a-f]{64}$/), hardware: z.string().max(200).optional(), at: z.number().int().min(0) });

export interface EnrolSelfOptions {
  /** ~/.beluga of this install. */
  readonly dir: string;
  /** Your identity, in hand (identity.json of a copy, or an account file). */
  readonly identity: Identity;
  readonly name: string;
  readonly platform: MachinePlatform;
  /** This hardware, as copy detection knows it (hardware.ts): a copy on another Mac enrols again. */
  readonly hardware?: string;
  /** The set your other devices have (an account file's), merged first. */
  readonly devset?: Pick<DeviceSetSync, 'roster' | 'forgotten'>;
  /** The lease as it stands (lease.ts), read with your identity; undefined when nobody holds one. */
  readonly lease?: () => Promise<Lease | undefined>;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

export interface EnrolSelfResult {
  /** This install's own device id and companion address now. */
  readonly device: string;
  readonly address: string;
  readonly cert: DeviceCert;
  /** False when it was already enrolled here: nothing was written. */
  readonly changed: boolean;
  /** Where your friends network runs: here, or on the device named. */
  readonly network: 'here' | { readonly id: string; readonly name: string };
}

/** Make this install a peer of your devices (see the top of the file). */
export async function enrolSelf(opts: EnrolSelfOptions): Promise<EnrolSelfResult> {
  const { dir, identity } = opts;
  const now = opts.now ?? Date.now;
  const done = await already(opts);
  if (done) return done;

  // What this install was until now: its device (the copied one's) and where it was dialed.
  const before = new DeviceSet({ file: path.join(dir, DEVICE_SET), keys: loadDeviceKeys(path.join(dir, DEVICE_KEY)), identity, now });
  const roster = before.roster();
  if (before.owner().peerId !== identity.peerId || (roster && roster.owner !== identity.peerId)) throw new Error('This Beluga is a computer of someone else’s devices: it can’t become one of yours');
  const was = before.self();
  const oldAddress = hex((await companionKeyPair(identity, path.join(dir, COMPANION_SEED))).publicKey);

  // 0. This computer's own identity, with its friends, kept before yours takes its place (BLG-1477).
  parkIdentity(dir, identity.peerId);

  // 1. Its own keys and address.
  writeJson(path.join(dir, DEVICE_KEY), { v: 1, seed: hex(newSeed()) });
  writeJson(path.join(dir, COMPANION_SEED), { seed: hex(newSeed()) });
  const keys = loadDeviceKeys(path.join(dir, DEVICE_KEY));
  const address = hex((await companionKeyPair(identity, path.join(dir, COMPANION_SEED))).publicKey);

  // 2. Signed in as a peer, and the device it came from as a peer too.
  const set = new DeviceSet({ file: path.join(dir, DEVICE_SET), keys, identity, now });
  if (opts.devset) set.merge(opts.devset);
  const cert = set.appCert(opts.name, opts.platform, { peer: true });
  const origin = was && was.device !== cert.device && set.holds(was) && kindOf(was) !== 'phone' ? asPeer(set, was) : undefined;
  // Phones paired on the other install are its own: none are this one's yet.
  set.release([]);

  // 3. Where its other devices are.
  const book = new MachineBook(path.join(dir, MACHINES));
  if (origin) book.add({ cert: origin, address: oldAddress, relays: [], name: origin.name, pairedAt: now(), lastSeen: now(), introduce: true });
  const lease = await opts.lease?.().catch(() => undefined);
  const fresh = lease && now() - lease.at < TAKEOVER_MS && lease.holder !== deviceId(cert) ? lease : undefined;
  const holder = fresh ? set.devices().find((c) => deviceId(c) === fresh.holder) : undefined;
  if (holder && fresh?.address && !book.get(deviceId(holder))) book.add({ cert: holder, address: fresh.address, relays: [], name: fresh.name, pairedAt: now(), lastSeen: now(), introduce: true });

  // 4. Your identity as the standby copy; the network stays where it runs.
  saveIdentity(path.join(dir, STANDBY_IDENTITY), identity);
  const elsewhere = fresh ? { id: fresh.holder, name: fresh.name } : lease ? undefined : runsElsewhere(set, cert, origin);
  if (elsewhere) {
    writeAlwaysOn(dir, { v: 1, at: elsewhere, since: now() });
    // This install's own key while your network runs elsewhere (as after a handover): your identity stays the standby copy.
    saveIdentity(path.join(dir, IDENTITY_FILE), generateIdentity());
  } else {
    // You on the network from here: identity.json is yours (one that was another stays beside it).
    const file = path.join(dir, IDENTITY_FILE);
    const current = readIdentityFile(file);
    if (current && current.peerId !== identity.peerId) saveIdentity(path.join(dir, BEFORE_ENROL_IDENTITY), current);
    if (current?.peerId !== identity.peerId) saveIdentity(file, identity);
  }

  writeJson(path.join(dir, ENROL_FILE), { v: 1, device: cert.device, ...(opts.hardware ? { hardware: opts.hardware } : {}), at: now() } satisfies z.infer<typeof Enrolled>);
  opts.log?.(`enrol: this Beluga is now ${cert.name}, a device of yours${elsewhere ? `; your network stays on ${elsewhere.name}` : ''}`);
  return { device: deviceId(cert), address, cert, changed: true, network: elsewhere ?? 'here' };
}

/**
 * With no lease at all, where your network may run now: the device this install was copied from,
 * else the newest other app of yours; none, and it's here.
 */
function runsElsewhere(set: DeviceSet, self: DeviceCert, origin: DeviceCert | undefined): { id: string; name: string } | undefined {
  if (origin) return { id: deviceId(origin), name: origin.name };
  const apps = set.devices().filter((c) => c.device !== self.device && (kindOf(c) === 'app' || kindOf(c) === 'peer'));
  const newest = [...apps].sort((a, b) => b.issuedAt - a.issuedAt)[0];
  return newest ? { id: deviceId(newest), name: newest.name } : undefined;
}

/** The device this install was, signed in again as a peer (once: one already a peer stays as it is). */
function asPeer(set: DeviceSet, was: DeviceCert): DeviceCert {
  const current = set.devices().find((c) => c.device === was.device) ?? was;
  if (kindOf(current) === 'peer') return current;
  const { device, link, box, name, platform } = current;
  const cert = set.issue({ device, link, box, name, platform, role: 'app' }, { peer: true });
  set.add(cert);
  return cert;
}

/** Enrolled here before, with the device key it has now and on this hardware: what it is, unchanged. */
async function already(opts: EnrolSelfOptions): Promise<EnrolSelfResult | undefined> {
  const parsed = Enrolled.safeParse(readJson(path.join(opts.dir, ENROL_FILE)));
  if (!parsed.success) return undefined;
  const mark = parsed.data;
  if (opts.hardware !== undefined && mark.hardware !== opts.hardware) return undefined;
  const keys = loadDeviceKeys(path.join(opts.dir, DEVICE_KEY));
  if (hex(keys.device.publicKey) !== mark.device) return undefined;
  const raw = readJson(path.join(opts.dir, DEVICE_SET)) as { self?: DeviceCert } | undefined;
  const self = raw?.self;
  if (!self || self.device !== mark.device || kindOf(self) !== 'peer') return undefined;
  const seed = readJson(path.join(opts.dir, COMPANION_SEED)) as { seed?: unknown } | undefined;
  if (typeof seed?.seed !== 'string') return undefined;
  const address = hex((await companionKeyPair(opts.identity, path.join(opts.dir, COMPANION_SEED))).publicKey);
  const w = whereabouts(opts.dir);
  return { device: deviceId(self), address, cert: self, changed: false, network: w.here ? 'here' : { id: w.id, name: w.name } };
}
