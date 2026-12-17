import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { deviceId } from '../src/companion/devices.js';
import type { DeviceCert } from '../src/companion/protocol.js';
import { type SwappableIdentity, swappableIdentity } from '../src/core/identity.js';
import { AlwaysOn } from '../src/machines/always-on.js';
import { writeAlwaysOn } from '../src/machines/always-on-state.js';
import type { MachineRecord } from '../src/machines/book.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { STANDBY_IDENTITY, identitiesAtStart } from '../src/machines/identity-load.js';
import { type Lease, type LeaseBoard, LeaseKeeper, RENEW_MS, TAKEOVER_MS } from '../src/machines/lease.js';
import type { Machines } from '../src/machines/machines.js';
import { type Identity, generateIdentity, saveIdentity } from '../src/net/crypto.js';
import type { MessageSocket } from '../src/net/transport.js';
import type { Settings } from '../src/shared/settings-schema.js';

/** You on the network moves between your peers by itself (BLG-1337). */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-peers-net-'));
  dirs.push(d);
  return d;
};

/** One clock for every install: it moves when a test says so (a millisecond per reading). */
let clock = 1_700_000_000_000;
const now = (): number => ++clock;

/** Two ends of a link, in memory. */
class End extends EventEmitter implements MessageSocket {
  peer!: End;
  isOpen = true;
  send(data: string): void {
    if (!this.isOpen) return;
    setImmediate(() => this.peer.isOpen && this.peer.emit('message', data));
  }
  close(code = 1000): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    setImmediate(() => {
      this.emit('close', code);
      if (this.peer.isOpen) {
        this.peer.isOpen = false;
        this.peer.emit('close', code);
      }
    });
  }
  terminate(): void {
    this.close(1006);
  }
  ping(): void {}
}
const pair = (): [End, End] => {
  const a = new End();
  const b = new End();
  a.peer = b;
  b.peer = a;
  return [a, b];
};

/** The lease, shared by every install (the DHT, in memory). */
function memoryBoard(): LeaseBoard & { lease?: Lease } {
  const board = {
    lease: undefined as Lease | undefined,
    read: async () => board.lease,
    write: async (_: unknown, lease: Omit<Lease, 'seq'>, seq: number) => {
      if (board.lease && seq <= board.lease.seq) throw new Error('older seq');
      board.lease = { ...lease, seq };
    },
  };
  return board;
}

interface Install {
  readonly dir: string;
  readonly name: string;
  readonly you: SwappableIdentity;
  readonly set: DeviceSet;
  readonly keys: ReturnType<typeof deviceKeys>;
  readonly net: string[];
  readonly book: Map<string, MachineRecord>;
  readonly heard: Map<string, number>;
  settings: Settings;
  ao: AlwaysOn;
  keeper: LeaseKeeper;
  machines: Machines;
  up: boolean;
}

const idOf = (i: Install): string => deviceId(i.set.self()!);

function assemble(dir: string, name: string, identity: Identity, keys: ReturnType<typeof deviceKeys>, all: () => readonly Install[], board: LeaseBoard, settings: Settings, book = new Map<string, MachineRecord>()): Install {
  const you = swappableIdentity(identity);
  const set = new DeviceSet({ file: path.join(dir, 'device-set.json'), keys, identity: you.identity, now });
  const me = { dir, name, you, set, keys, net: [] as string[], book, heard: new Map<string, number>(), settings, up: true } as Install;
  const reachable = (id: string): Install | undefined => all().find((o) => o !== me && o.up && o.set.self() && idOf(o) === id);
  me.machines = {
    set,
    book: { get: (id: string) => me.book.get(id), all: () => [...me.book.values()] },
    drives: (r: MachineRecord) => me.book.has(deviceId(r.cert)) && set.holds(r.cert),
    lastHeard: (id: string) => me.heard.get(id),
    hereName: () => name,
    poll: () => Promise.resolve(),
    openLink: (r: MachineRecord): Promise<MessageSocket> => {
      const there = reachable(deviceId(r.cert));
      if (!there) return Promise.reject(new Error(`${r.name} isn't reachable`));
      const [here, far] = pair();
      far.once('message', (text: string) => there.ao.serve(far, set.self()!, text));
      return Promise.resolve(here);
    },
  } as unknown as Machines;
  me.ao = new AlwaysOn({
    dir,
    machines: me.machines,
    you,
    network: () => ({ set: (on) => (me.net.push(on ? 'on' : 'off'), Promise.resolve()), rename: (n) => void me.net.push(`name:${n}`) }),
    settings: { load: () => me.settings, save: (patch) => void (me.settings = { ...me.settings, ...patch }) },
    pinAddress: () => undefined,
    phones: () => [],
    stepMs: 2_000,
    now,
  });
  me.keeper = new LeaseKeeper({ host: me.ao, board, self: () => ({ id: idOf(me), name }), heard: (id) => me.heard.get(id), reachable: async (id) => reachable(id) !== undefined, now });
  return me;
}

/** Your Studio (it holds your identity and network) and the Air, a peer added to it; `computer`: a Mac mini too. */
function world(opts: { computer?: boolean } = {}) {
  const me = generateIdentity();
  const board = memoryBoard();
  const all: Install[] = [];
  const studioDir = tmp();
  saveIdentity(path.join(studioDir, 'identity.json'), me);
  const studio = assemble(studioDir, 'Studio', me, deviceKeys(newSeed()), () => all, board, { name: 'kayra', network: true } as Settings);
  studio.set.appCert('Studio', 'macos', { peer: true });
  all.push(studio);
  // The Air joined as a peer (join.ts): its own key in identity.json, yours as its standby copy, your network on the Studio.
  const airDir = tmp();
  const airKey = generateIdentity();
  saveIdentity(path.join(airDir, 'identity.json'), airKey);
  const air = assemble(airDir, 'Air', airKey, deviceKeys(newSeed()), () => all, board, { name: 'kayra' } as Settings);
  const airCert = studio.set.issue({ device: hex(air.keys.device.publicKey), link: hex(air.keys.link.publicKey), box: hex(air.keys.box.publicKey), name: 'Air', platform: 'macos', role: 'app' }, { peer: true });
  air.set.joined(airCert, studio.set.add(airCert));
  saveIdentity(path.join(airDir, STANDBY_IDENTITY), me);
  writeAlwaysOn(airDir, { v: 1, at: { id: deviceId(studio.set.self()!), name: 'Studio' }, since: now() });
  all.push(air);
  let mini: Install | undefined;
  if (opts.computer) {
    const miniDir = tmp();
    saveIdentity(path.join(miniDir, 'identity.json'), generateIdentity());
    mini = assemble(miniDir, 'Mac mini', generateIdentity(), deviceKeys(newSeed()), () => all, board, { name: 'server' } as Settings);
    const cert = studio.set.issue({ device: hex(mini.keys.device.publicKey), link: hex(mini.keys.link.publicKey), box: hex(mini.keys.box.publicKey), name: 'Mac mini', platform: 'linux', role: 'computer' });
    mini.set.joined(cert, studio.set.add(cert));
    all.push(mini);
  }
  // Each knows the newest set and the others (what syncing does).
  for (const x of all) x.set.merge(studio.set.syncFrame());
  const certs: DeviceCert[] = all.map((x) => x.set.self()!);
  for (const x of all) for (const c of certs) if (c.device !== x.set.self()!.device) x.book.set(deviceId(c), { cert: c, address: '0'.repeat(64), relays: [], name: c.name, pairedAt: 1 });
  // Your friends network, on the Studio.
  writeFileSync(path.join(studioDir, 'friends.json'), JSON.stringify({ friends: ['mia'] }));
  mkdirSync(path.join(studioDir, 'dms'));
  writeFileSync(path.join(studioDir, 'dms', 'mia.jsonl'), '{"text":"hi"}\n');
  return { me, board, all, studio, air, mini };
}

/** Who is you on the network right now, by name: never two, never none while one is up. */
const holders = (all: readonly Install[]): string[] => all.filter((x) => x.ao.holding()).map((x) => x.name);

/** Each install heard from each other one that is up, just now (the 30-second poll). */
const polled = (all: readonly Install[]): void => {
  for (const x of all) for (const o of all) if (o !== x && o.up) x.heard.set(idOf(o), clock);
};

describe('two peers online', () => {
  it('one holds the lease and runs your network, the other mirrors it with a fresh replica', async () => {
    const { me, board, studio, air } = world();
    expect(studio.ao.involved()).toBe(true);
    expect(air.ao.involved()).toBe(true);
    polled([studio, air]);
    await studio.keeper.tick();
    await air.keeper.tick();
    expect(board.lease?.holder).toBe(idOf(studio));
    expect(studio.ao.holding()).toBe(true);
    expect(air.ao.holding()).toBe(false);
    expect(air.ao.at()).toBe(idOf(studio));
    // The mirror keeps a replica and your identity's standby copy, ready to take over.
    expect(air.ao.canStandIn()).toBe(true);
    expect(air.ao.leaseIdentity()?.peerId).toBe(me.peerId);
    // On every sync the holder says it holds it.
    expect(studio.machines.network?.holds()).toBe(true);
    expect(air.machines.network?.holds()).toBe(false);
  });

  it('stopping the holder cleanly hands your network to the other within seconds', async () => {
    const { me, board, studio, air } = world();
    polled([studio, air]);
    await studio.keeper.tick();
    const started = Date.now();
    expect(await studio.ao.release()).toBe('Air');
    // The new holder renews the lease at once (no wait for its next round).
    await new Promise((r) => setTimeout(r, 20));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(air.ao.holding()).toBe(true);
    expect(air.you.current().peerId).toBe(me.peerId);
    expect(air.net.at(-1)).toBe('on');
    expect(readFileSync(path.join(air.dir, 'friends.json'), 'utf8')).toContain('mia');
    expect(board.lease?.holder).toBe(idOf(air));
    // The Studio is a mirror now: it shows your network through the Air.
    expect(studio.ao.holding()).toBe(false);
    expect(studio.ao.at()).toBe(idOf(air));
    expect(studio.net.at(-1)).toBe('off');
  });

  it('with nobody heard lately, there is nobody to hand it to: it says so and keeps going', async () => {
    const { studio } = world();
    expect(await studio.ao.release()).toBeUndefined();
    expect(studio.ao.holding()).toBe(true);
  });
});

describe('a holder that vanishes', () => {
  it('is replaced after the wait, keeps nothing to hand back, and comes back as a mirror, never a second you', async () => {
    const { me, board, all, studio, air } = world();
    polled(all);
    await studio.keeper.tick();
    await air.keeper.tick();
    expect(air.ao.canStandIn()).toBe(true);

    // The Studio goes offline (asleep, or its network gone): no renewals, no answers.
    studio.up = false;
    await air.keeper.tick();
    expect(air.ao.holding()).toBe(false);
    clock += TAKEOVER_MS + 1_000;
    await air.keeper.tick();
    expect(air.ao.holding()).toBe(true);
    expect(air.you.current().peerId).toBe(me.peerId);
    // A peer took over for good: no stand-in note, nothing to hand back.
    expect(air.ao.view().standIn).toBeUndefined();
    expect(board.lease?.holder).toBe(idOf(air));
    // After a restart the Air is still you.
    expect(identitiesAtStart(air.dir, () => undefined).local.peerId).toBe(me.peerId);

    // The Studio wakes: it asks the lease before going online, and is a mirror of the Air.
    studio.up = true;
    const why = await studio.keeper.mayRun();
    expect(why).toMatch(/Air is you on the network/);
    expect(studio.ao.holding()).toBe(false);
    expect(studio.ao.at()).toBe(idOf(air));
    // And the Air keeps it while the Studio answers.
    polled(all);
    await air.keeper.tick();
    expect(air.ao.holding()).toBe(true);
    expect(board.lease?.holder).toBe(idOf(air));
  });

  it('with several peers waiting, only one takes over: the next finds its lease and follows it', async () => {
    const { all, studio, air } = world();
    // A third peer, the iMac, added the same way.
    const imacDir = tmp();
    saveIdentity(path.join(imacDir, 'identity.json'), generateIdentity());
    const imac = assemble(imacDir, 'iMac', generateIdentity(), deviceKeys(newSeed()), () => all, (studio.keeper as unknown as { opts: { board: LeaseBoard } }).opts.board, { name: 'kayra' } as Settings);
    const cert = studio.set.issue({ device: hex(imac.keys.device.publicKey), link: hex(imac.keys.link.publicKey), box: hex(imac.keys.box.publicKey), name: 'iMac', platform: 'macos', role: 'app' }, { peer: true });
    imac.set.joined(cert, studio.set.add(cert));
    saveIdentity(path.join(imacDir, STANDBY_IDENTITY), studio.you.current());
    writeAlwaysOn(imacDir, { v: 1, at: { id: idOf(studio), name: 'Studio' }, since: now() });
    all.push(imac);
    for (const x of all) x.set.merge(studio.set.syncFrame());
    for (const x of all) for (const o of all) if (o !== x) x.book.set(idOf(o), { cert: o.set.self()!, address: '0'.repeat(64), relays: [], name: o.name, pairedAt: 1 });
    polled(all);
    await studio.keeper.tick();
    await air.keeper.tick();
    await imac.keeper.tick();

    studio.up = false;
    clock += TAKEOVER_MS + 1_000;
    const order = [air, imac].sort((a, b) => a.ao.takeoverDelayMs() - b.ao.takeoverDelayMs());
    const [first, next] = order as [Install, Install];
    expect(first.ao.takeoverDelayMs()).toBe(0);
    expect(next.ao.takeoverDelayMs()).toBeGreaterThan(0);
    await next.keeper.tick();
    await first.keeper.tick();
    expect(first.ao.holding()).toBe(true);
    expect(next.ao.holding()).toBe(false);
    // Later, the next one finds the first's lease and shows your network through it.
    clock += 5 * 60_000;
    await next.keeper.tick();
    expect(next.ao.holding()).toBe(false);
    expect(next.ao.at()).toBe(idOf(first));
  });
});

describe('a chosen Always On', () => {
  it('an Always On from before the update keeps working: it becomes the computer that is you while your devices sleep', async () => {
    const { all, studio, mini } = world({ computer: true });
    const m = mini!;
    // Made Always On before BLG-1440: the Mac mini holds you, the Studio shows your network through it.
    await studio.ao.make(idOf(m));
    expect(m.ao.holding()).toBe(true);
    // The update: the Studio starts, and the Mac mini is now allowed to stand in.
    studio.ao.start();
    expect(studio.settings.standbyComputers).toEqual([idOf(m)]);
    // The Studio is awake, so it takes you back at once; the Mac mini keeps its standby copy.
    polled(all);
    await m.keeper.tick();
    await studio.keeper.tick();
    expect(studio.ao.holding()).toBe(true);
    expect(m.ao.holding()).toBe(false);
    expect(existsSync(path.join(m.dir, STANDBY_IDENTITY))).toBe(true);
    expect(holders(all)).toEqual(['Studio']);
  });

});

describe('a computer without the app, while your devices sleep (BLG-1440)', () => {
  /** A few lease rounds on every install that is up, each heard by the others. */
  const rounds = async (all: readonly Install[], n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      clock += RENEW_MS;
      polled(all);
      for (const x of all) if (x.up) await x.keeper.tick();
    }
  };

  it('is fed your identity and a replica, is you only while every device with the app sleeps, and hands you back when one wakes', async () => {
    const { me, all, studio, air, mini } = world({ computer: true });
    const m = mini!;
    // Asked once when it was added: yes. The setting follows you to the Air.
    await studio.ao.allowStandIn(idOf(m), true);
    air.settings = { ...air.settings, standbyComputers: studio.settings.standbyComputers };
    await rounds(all, 1);
    await studio.ao.whileHolding();
    expect(m.ao.leaseIdentity()?.peerId).toBe(me.peerId);
    expect(m.ao.canStandIn()).toBe(true);
    // While a device of yours with the app is awake, the Mac mini only waits, however long.
    await rounds(all, 12);
    expect(holders(all)).toEqual(['Studio']);

    // The Studio sleeps: the Air, awake, takes over within about a minute; the Mac mini still waits.
    studio.up = false;
    await rounds(all, Math.ceil((TAKEOVER_MS + air.ao.takeoverDelayMs()) / RENEW_MS) + 1);
    expect(holders(all.filter((x) => x.up))).toEqual(['Air']);
    expect(m.ao.holding()).toBe(false);

    // The Air sleeps too: only then the Mac mini is you, from its replica.
    air.up = false;
    await rounds(all, Math.ceil((TAKEOVER_MS + m.ao.takeoverDelayMs()) / RENEW_MS) + 1);
    expect(holders([m])).toEqual(['Mac mini']);
    expect(m.you.current().peerId).toBe(me.peerId);
    expect(m.net.at(-1)).toBe('on');
    writeFileSync(path.join(m.dir, 'dms', 'mia.jsonl'), `${readFileSync(path.join(m.dir, 'dms', 'mia.jsonl'), 'utf8')}{"text":"while your Macs slept"}\n`);

    // The Studio wakes. Its first round finds the Mac mini in the lease and stops: never two of you.
    studio.up = true;
    polled(all);
    await studio.keeper.tick();
    const online = (): string[] => holders(all.filter((x) => x.up));
    expect(online()).toEqual(['Mac mini']);
    // Its next round takes you back, with what came meanwhile; the Mac mini keeps its standby copy.
    await studio.keeper.tick();
    expect(online()).toEqual(['Studio']);
    expect(readFileSync(path.join(studio.dir, 'dms', 'mia.jsonl'), 'utf8')).toContain('while your Macs slept');
    expect(m.ao.leaseIdentity()?.peerId).toBe(me.peerId);
    expect(m.net.at(-1)).toBe('off');
    // And it is fed again, ready for the next time.
    await studio.ao.whileHolding();
    expect(m.ao.canStandIn()).toBe(true);
    // The Air wakes too: it finds the Studio in the lease and stops, never a second you.
    air.up = true;
    await rounds(all, 6);
    expect(holders(all)).toEqual(['Studio']);
  });

  it('one you did not allow is never fed and never you', async () => {
    const { all, studio, air, mini } = world({ computer: true });
    const m = mini!;
    await rounds(all, 1);
    await studio.ao.whileHolding();
    expect(m.ao.involved()).toBe(false);
    studio.up = false;
    air.up = false;
    await rounds(all, 20);
    expect(m.ao.holding()).toBe(false);
    expect(existsSync(path.join(m.dir, STANDBY_IDENTITY))).toBe(false);
  });

  it('allowed no longer, it drops its copy of your identity', async () => {
    const { all, studio, mini } = world({ computer: true });
    const m = mini!;
    await studio.ao.allowStandIn(idOf(m), true);
    await rounds(all, 1);
    await studio.ao.whileHolding();
    expect(existsSync(path.join(m.dir, STANDBY_IDENTITY))).toBe(true);
    await studio.ao.allowStandIn(idOf(m), false);
    await new Promise((done) => setTimeout(done, 20));
    expect(studio.settings.standbyComputers).toEqual([]);
    expect(existsSync(path.join(m.dir, STANDBY_IDENTITY))).toBe(false);
    expect(m.ao.canStandIn()).toBe(false);
  });

  it('quitting with no other device awake hands you to it at once', async () => {
    const { all, studio, air, mini } = world({ computer: true });
    const m = mini!;
    await studio.ao.allowStandIn(idOf(m), true);
    air.up = false;
    polled(all);
    studio.heard.delete(idOf(air));
    expect(await studio.ao.release()).toBe('Mac mini');
    expect(holders(all)).toEqual(['Mac mini']);
  });

  it('only a computer without the app may be allowed', async () => {
    const { studio, air } = world();
    await expect(studio.ao.allowStandIn(idOf(air), true)).rejects.toThrow(/without the app/);
  });
});
