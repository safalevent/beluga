import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountFileError, readAccountFile } from '../src/account/file.js';
import { deviceKeys, kindOf, newSeed, roleOf, verifyCert, verifyRoster } from '../src/companion/device-crypto.js';
import { COMPANION_PROTO, DeviceCert, DeviceRoster, DeviceSetSync, MachinePair, SINCE } from '../src/companion/protocol.js';
import { initialState } from '../src/core/store.js';
import { replay, withDefaults } from '../src/ipc/state-compat.js';
import { askedByOfChannel, ringsElsewhere, withoutAskedElsewhere } from '../src/machines/attention.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { MachineInfo } from '../src/machines/info.js';
import { Lease } from '../src/machines/lease.js';
import { MachineOutbox, OUTBOX_FILE } from '../src/machines/outbox.js';
import { skewOf } from '../src/machines/versions.js';
import { wakeTargets } from '../src/machines/wake.js';
import { generateIdentity } from '../src/net/crypto.js';
import { askedByOf } from '../src/shared/asked-by.js';

/**
 * Older apps, computers and phones keep working (BLG-1350): every field and frame one you on every
 * device added is read as absent by a side without it, and a newer side never needs it from an older
 * one. "Old" readers here are this version's schemas without the new parts, which is how an older
 * build's zod objects read them (unknown keys dropped).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-one-you-compat-'));
  dirs.push(d);
  return d;
};

/** Your set on the Studio, with the Air signed in as a peer and a headless box as a computer. */
function yourSet() {
  const me = generateIdentity();
  const set = new DeviceSet({ file: path.join(tmp(), 'device-set.json'), keys: deviceKeys(newSeed()), identity: me });
  const studio = set.appCert('Studio', 'macos', { peer: true });
  const air = deviceKeys(newSeed());
  const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
  const airCert = set.issue({ device: hex(air.device.publicKey), link: hex(air.link.publicKey), box: hex(air.box.publicKey), name: 'Air', platform: 'macos', role: 'app' }, { peer: true });
  set.add(airCert);
  const box = deviceKeys(newSeed());
  set.add(set.issue({ device: hex(box.device.publicKey), link: hex(box.link.publicKey), box: hex(box.box.publicKey), name: 'build-box', platform: 'linux', role: 'computer' }));
  return { me, set, studio, airCert };
}

// What an install from before peers (BLG-1334) reads.
const OldCert = DeviceCert.omit({ peer: true, peerSig: true });
const OldRoster = DeviceRoster.extend({ devices: z.array(OldCert) });
const OldSync = DeviceSetSync.omit({ reach: true }).extend({ roster: OldRoster.optional() });

describe('peer certificates', () => {
  it('an older install reads a peer as a plain app that still verifies, and the set’s signature still holds', () => {
    const { set, airCert } = yourSet();
    const old = OldCert.parse(airCert);
    expect(old).not.toHaveProperty('peer');
    expect(old).not.toHaveProperty('peerSig');
    expect(verifyCert(old as DeviceCert)).toBe(true);
    expect(roleOf(old)).toBe('app');
    const roster = OldRoster.parse(set.roster());
    expect(verifyRoster(roster as DeviceRoster)).toBe(true);
    expect(roster.devices.map((c) => c.name).sort()).toEqual(['Air', 'Studio', 'build-box']);
  });

  it('a new install reads an older app’s certificate as an app, and a peer flag without its own signature is refused', () => {
    const { airCert } = yourSet();
    const { peer: _p, peerSig: _s, ...plain } = airCert;
    expect(verifyCert(plain as DeviceCert)).toBe(true);
    expect(kindOf(plain)).toBe('app');
    expect(kindOf(airCert)).toBe('peer');
    // A peer flag can't be added by hand: it needs your identity's own signature.
    expect(verifyCert({ ...plain, peer: true } as DeviceCert)).toBe(false);
  });
});

describe('the device set’s sync and pairing frames', () => {
  it('`reach` is dropped by an older install, absent from one, and a garbled one is read as none', () => {
    const { set } = yourSet();
    const reach = { address: 'a'.repeat(64), relays: [], holds: true as const };
    const frame = { ...set.syncFrame(), reach };
    expect(DeviceSetSync.parse(frame).reach).toMatchObject({ holds: true });
    const old = OldSync.parse(frame);
    expect(old).not.toHaveProperty('reach');
    expect(verifyRoster(old.roster as DeviceRoster)).toBe(true);
    // From an older install: no reach, and the frame reads whole.
    expect(DeviceSetSync.parse(old).reach).toBeUndefined();
    expect(DeviceSetSync.parse({ ...set.syncFrame(), reach: { address: 'nope' } }).reach).toBeUndefined();
  });

  it('`screen` in mp_keys and `standby` in mp_ok are optional both ways', () => {
    const keys = { t: 'mp_keys', proto: 1, mac: 'm', device: 'a'.repeat(64), link: 'b'.repeat(64), box: 'c'.repeat(64), name: 'Air', platform: 'macos', version: '0.9.0', address: 'd'.repeat(64), deviceSig: 's', linkSig: 's' } as const;
    expect(MachinePair.parse(keys)).not.toHaveProperty('screen');
    expect(MachinePair.parse({ ...keys, screen: true })).toMatchObject({ screen: true });
    const { set, airCert } = yourSet();
    const ok = { t: 'mp_ok', mac: 'm', cert: airCert, roster: set.roster() } as const;
    expect(MachinePair.parse(ok)).not.toHaveProperty('standby');
  });

  it('a lease from before `address` reads whole; one with a garbled address keeps the rest', () => {
    const lease = { v: 1, holder: 'a'.repeat(16), name: 'Studio', at: 1 };
    expect(Lease.parse(lease)).toEqual(lease);
    expect(Lease.parse({ ...lease, address: 'nope' })).toEqual(lease);
  });
});

describe('askedBy and the askers', () => {
  const state = () => {
    const s = initialState('room');
    return { ...s, projects: [{ id: 'p', name: 'app', root: '/code/app', base: 'main', workspaces: [{ id: 'asked', name: 'asked', kind: 'worktree', askedBy: { kind: 'device', id: '0123456789abcdef', name: 'Studio' } }, { id: 'mine', name: 'mine', kind: 'worktree' }] }] } as unknown as typeof s;
  };

  it('an older daemon’s state (no askers, no askedBy) reads whole, and its work rings here', () => {
    const { askers: _a, ...older } = initialState('room') as unknown as Record<string, unknown>;
    const read = withDefaults(older as never);
    expect(read.askers).toEqual({});
    const plain = { ...read, projects: [{ id: 'p', name: 'app', root: '/code/app', base: 'main', workspaces: [{ id: 'w', name: 'w', kind: 'worktree' }] }] } as never;
    expect(askedByOfChannel(plain, 'ws:w')).toBeUndefined();
    expect(ringsElsewhere(plain, 'ws:w')).toBeUndefined();
  });

  it('a newer host’s asker this version doesn’t know is read as none: ordinary work that rings here', () => {
    expect(askedByOf({ kind: 'team', id: 'x', name: 'Ops' })).toBeUndefined();
    expect(askedByOf({ kind: 'device', id: '0123456789abcdef', name: 'Studio', extra: 1 })).toEqual({ kind: 'device', id: '0123456789abcdef', name: 'Studio' });
    const s = state();
    const odd = { ...s, askers: { x: true }, projects: [{ ...s.projects[0]!, workspaces: [{ id: 'w', name: 'w', kind: 'worktree', askedBy: { kind: 'team', id: 'x', name: 'Ops' } }] }] } as never;
    expect(ringsElsewhere(odd, 'ws:w')).toBeUndefined();
  });

  it('the askers action from a newer daemon replays, and an older screen without it skips it and asks again', () => {
    const s = state();
    const next = replay(s, { type: 'askers', askers: { '0123456789abcdef': true } } as never);
    expect(next.outcome).toBe('ok');
    expect(withoutAskedElsewhere(next.state).projects[0]!.workspaces.map((w) => w.id)).toEqual(['mine']);
    // An action a reader doesn't know is skipped, never applied wrongly.
    expect(replay(s, { type: 'askers-next', askers: {} } as never).outcome).toBe('unknown');
  });
});

describe('network interfaces in info, and waking', () => {
  const info = { at: 1, cpus: 8, loadPerCore: 0.1, memory: { freeGB: 8, totalGB: 16 }, agentsRunning: 0, runtimes: [], gh: 'missing', mcp: [], projects: [] };
  const nic = { mac: '00:11:22:33:44:55', address: '192.168.1.2', netmask: '255.255.255.0' };

  it('an older computer’s info (no nics) reads whole, and there is nothing to wake it with', () => {
    const parsed = MachineInfo.parse(info);
    expect(parsed.nics).toBeUndefined();
    expect(wakeTargets([nic], parsed.nics ?? [])).toEqual([]);
    expect(wakeTargets([nic], [{ ...nic, address: '192.168.1.9' }])).toHaveLength(1);
  });

  it('an older app drops the nics it doesn’t know', () => {
    const OldInfo = MachineInfo.omit({ nics: true });
    expect(OldInfo.parse({ ...info, nics: [nic] })).not.toHaveProperty('nics');
  });
});

describe('the outbox', () => {
  it('keeps what it can read from a newer app’s file, skips what it can’t, and sends a plain session.submit', async () => {
    const dir = tmp();
    const machine = '0123456789abcdef';
    const good = { id: '11111111-1111-4111-8111-111111111111', machine, method: 'session.submit', args: ['hi', { channel: 'ws:w' }], at: 1, newer: 'kept aside' };
    writeFileSync(path.join(dir, OUTBOX_FILE), JSON.stringify({ v: 1, items: [good, { id: 'x', what: 'a shape from later' }] }));
    const box = new MachineOutbox(path.join(dir, OUTBOX_FILE));
    expect(box.count(machine)).toBe(1);
    const sent: Array<{ method: string; args: readonly unknown[] }> = [];
    expect(await box.flush(machine, async (method, args) => (sent.push({ method, args }), 'sent' as const))).toBe(1);
    // What an older computer gets is the call it always knew.
    expect(sent).toEqual([{ method: 'session.submit', args: ['hi', { channel: 'ws:w' }] }]);
  });

  it('a file of an unknown version is read as empty, not as an error', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, OUTBOX_FILE), JSON.stringify({ v: 2, items: [] }));
    expect(new MachineOutbox(path.join(dir, OUTBOX_FILE)).count('0123456789abcdef')).toBe(0);
  });
});

describe('the account file, and versions', () => {
  it('an account file from a newer Beluga is refused in words, never half read', () => {
    const bytes = Buffer.concat([Buffer.from('BELUGA-ACCOUNT\n'), Buffer.from([9]), Buffer.alloc(4)]);
    expect(() => readAccountFile(bytes)).toThrow(AccountFileError);
    expect(() => readAccountFile(bytes)).toThrow(/newer Beluga/);
  });

  it('a computer one IPC version apart is older or newer, never refused', () => {
    expect(skewOf(3, 2)).toBe('older');
    expect(skewOf(3, 4)).toBe('newer');
    expect(skewOf(3, undefined)).toBe('same');
  });
});

describe('the phone protocol only grew', () => {
  it('every SINCE entry is at most the current minor', () => {
    for (const [k, v] of Object.entries(SINCE)) expect(v, k).toBeLessThanOrEqual(COMPANION_PROTO.minor);
  });
});
