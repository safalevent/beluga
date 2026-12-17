/// <reference path="../net/mesh/modules.d.ts" />
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type DHT from 'hyperdht';
import type { KeyPair, NoiseSocket } from 'hyperdht';
import { type DeviceKeys, hex, isDriven, kindOf, roleOf } from '../companion/device-crypto.js';
import { DialError, type OpenRelay, dialMac } from '../companion/dial.js';
import { type DeviceBook, deviceId } from '../companion/devices.js';
import type { DeviceCert, DeviceReach, PhoneComputer } from '../companion/protocol.js';
import type { RelayRoute } from '../companion/relay.js';
import type { Identity } from '../net/crypto.js';
import { type MessageSocket, fromStream } from '../net/transport.js';
import { MachineBook, type MachineRecord } from './book.js';
import { DeviceSet, type SetDeviceView } from './controllers.js';
import { loadDeviceKeys } from './device-key.js';
import { type ComputerOffer, joinComputer, nodeOpenRelay } from './enroll.js';
import { IPC_VERSION, encodeFrame, parseClientFrame } from '../ipc/protocol.js';
import { StateCache } from './cache.js';
import { FileCache } from './files.js';
import { readJson } from '../net/mesh/files.js';
import { FileCopies } from './copies.js';
import { MachineDoor } from './door.js';
import { MachineOutbox, OUTBOX_FILE } from './outbox.js';
import { isTunnelsHello } from './forward.js';
import { isAlwaysOnHello } from './always-on-bundle.js';
import { isTeamRelayHello } from '../core/team/account.js';
import type { MachineIcon } from '../shared/settings-schema.js';
import { type ComputerUpdater, type Skew, type UpdateAnswer, type UpdateMode, leftBehind, skewOf, skewWords } from './versions.js';
import { type MachineInfo, MachineSync } from './info.js';
import type { AppUpdateBridge, AppUpdateReport } from './app-update.js';
import { type SetupAsk, type SetupRun, itemsWords, notReadyOf } from './setup-model.js';
import { WAKE_RETRY_MS, type WakeNic, wakeOnLan } from './wake.js';
import { PhonePushes, phoneComputers, runsOnWords } from './phones.js';
import { ComputerPairing, type ComputerPairingEnd, type ComputerPairingInfo, hasScreen, standbyOf } from './join.js';
import { type InviteArrival, InviteHost, type InviteInfo, useInvite } from './invite.js';
import { Nearby, type NearbyOptions, type NearbyView, newNearbyId, pictureChoices } from './nearby.js';
import { identityPem, saveIdentity } from '../net/crypto.js';
import { writeAlwaysOn } from './always-on-state.js';
import { STANDBY_IDENTITY } from './identity-load.js';
import { type SshPairing, listSshHosts, openSshPairing } from './ssh-pair.js';
import type { SettingsSync, SettingsSyncView } from './sync.js';
import type { EnvSync } from './env-sync.js';
import type { RunOnDevice } from './run-on.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { introKeyPair, standbyIdentity } from './identity-load.js';
import type { AskedBy } from '../shared/asked-by.js';

/**
 * Your devices in the daemon (BLG-774): this install's device key, your device set, the computers
 * it drives (machines.json), joining a computer from the app and being joined as a computer, and
 * keeping the set the same on all of them.
 *
 * Keeping it the same: whenever the set changes here (a device joined, a phone went, something was
 * forgotten), this install dials every device of yours it knows an address for and they swap
 * `devset` frames; each merges what the other said (controllers.ts). The holder of your identity
 * signs the result and passes it on, so a forget made on any computer reaches the app and from there
 * every computer. Who can't be reached now is tried again every minute.
 */

const SYNC_RETRY_MS = 60_000;
const SYNC_TIMEOUT_MS = 15_000;
const MAX_SYNC_BYTES = 1024 * 1024;
/** A link carries the app protocol too: as much as a screen's socket does (daemon/server.ts MAX_FRAME_BYTES). */
const MAX_LINK_BYTES = 8 * 1024 * 1024;
/** How often the app asks each computer what it has free (BLG-778), and how long one unheard from still counts as online. */
const POLL_MS = 30_000;
/** Adding a device found nearby, and its pairing can't be reached (it is not the CLI's code, so no `beluga pair` here). */
const NEARBY_NOT_ANSWERING = 'That device isn’t answering. Check I Already Use Beluga is still open on it, then try again.';
const ONLINE_GRACE = 2.5;
/** How long a computer just added is still looked for, not offline, before it first answers (BLG-1409). */
const JUST_ADDED_MS = 2 * 60_000;

export type MachinePlatform = 'macos' | 'linux' | 'windows';
export const platformHere = (p: NodeJS.Platform = process.platform): MachinePlatform => (p === 'darwin' ? 'macos' : p === 'win32' ? 'windows' : 'linux');

/** A computer as the app lists it: who it is, whether it answers, and what it has free (BLG-778). */
/** This computer in its own Your Computers row (BLG-1442): renamed there like any other. */
export interface HereLook {
  readonly id: string;
  readonly name: string;
  readonly icon?: MachineIcon;
}

export interface MachineView {
  readonly id: string;
  readonly name: string;
  /** Its icon as kept on it (BLG-780); `auto` or none: its kind's own. */
  readonly icon?: MachineIcon;
  readonly platform: DeviceCert['platform'];
  readonly version?: string;
  readonly pairedAt: number;
  readonly lastSeen?: number;
  /** It answered the last ask (online), didn't (offline), or hasn't been asked yet (unknown). */
  readonly status: 'online' | 'offline' | 'unknown';
  /** The link's round trip at the last ask (ms). */
  readonly rttMs?: number;
  /** What it said it has free, as of `info.at` (kept while it's offline). */
  readonly info?: MachineInfo;
  /** It is you on the network now (BLG-796; a computer without the app holds it while your devices sleep, BLG-1440). */
  readonly alwaysOn?: boolean;
  /** It may be you on the network while your Macs and PCs sleep (BLG-1440). */
  readonly standsIn?: true;
  /** It's another Mac or PC of yours with the app (a peer, BLG-1334), not a computer you only drive. */
  readonly peer?: true;
  /** It said it doesn't run work from your other devices now (Let My Other Devices Run Work Here is off, BLG-1338). */
  readonly closed?: true;
  /** Its app protocol against this app's (BLG-777): another one is listed read-only, said in words, with which side to update. */
  readonly skew: Skew;
  readonly readOnly?: boolean;
  readonly note?: string;
  readonly update?: 'computer' | 'app';
  /** What kind of computer it is and its cloud region, as it said (BLG-782). */
  readonly kind?: MachineInfo['kind'];
  readonly region?: string;
  readonly distro?: MachineInfo['distro'];
  readonly distroVersion?: string;
  /** Your secrets sync with it (you said Keep My Secrets in Sync for it, BLG-805). */
  readonly secrets?: boolean;
  /** The ssh host it was added over: Open in Editor opens its folders over Remote-SSH (BLG-794). */
  readonly ssh?: string;
}

interface Live {
  readonly at: number;
  readonly ok: boolean;
  readonly rttMs?: number;
  readonly info?: MachineInfo;
}

export interface MachinesOptions {
  /** ~/.beluga: device-key.json, device-set.json and machines.json live here. */
  readonly dir: string;
  readonly identity: Identity;
  /** The phones this install paired: they're in the set too. */
  readonly devices: DeviceBook;
  readonly node: () => Promise<DHT>;
  /** This install's companion address (hex) and relay: where the others dial it. */
  readonly address: () => string;
  readonly relayUrl: () => string | undefined;
  readonly relay?: { add(route: RelayRoute): void; remove(publicKey: Buffer): void };
  readonly name: () => string;
  readonly version: string;
  readonly platform?: MachinePlatform;
  /** Cut a phone off on this install (its certificate and link go). */
  readonly removePhone: (id: string) => void;
  /** Something the host follows changed: run the node, publish the relay record. */
  readonly onChange?: () => void;
  readonly keys?: DeviceKeys;
  readonly openRelay?: OpenRelay;
  readonly ttlMs?: number;
  /** Tests: never dial hyperdht (the relay only), as a network that can't would. */
  readonly refuseDirect?: boolean;
  readonly staggerMs?: number;
  readonly retryMs?: number;
  /** On a computer: what it has free, said to an app of yours that asks (info.ts). */
  readonly info?: () => Promise<MachineInfo>;
  /** Finding a new device on the local network (BLG-1398); tests pass a bus of their own. */
  readonly nearby?: NearbyOptions;
  /** How often the app asks its computers (30 s). */
  readonly pollMs?: number;
  /** Wake a sleeping computer from the same network (wake.ts wakeOnLan; tests pass their own). */
  readonly wake?: (nics: readonly WakeNic[]) => Promise<boolean>;
  /** The waits between asks after a wake (WAKE_RETRY_MS). */
  readonly wakeRetryMs?: readonly number[];
  /** The demo's computers, listed after any real ones (demo.ts, BLG-779). */
  readonly demo?: () => readonly MachineView[];
  /** Update It on one of the demo's devices. */
  readonly demoUpdate?: (id: string, mode: UpdateMode) => UpdateAnswer;
  /** This install runs the app (a Mac or PC you sit at): a pairing adds it as a peer (BLG-1336). Default: join.ts hasScreen. */
  readonly screen?: () => boolean;
  /** On a computer: an app of yours driving it, its hello read (the daemon server's adoptMachine, BLG-775). */
  /** `device`: who drives it, from the link's certificate: what it starts remembers who asked (BLG-1340). */
  readonly adopt?: (socket: MessageSocket, hello: string, device: AskedBy) => void;
  /** Waits between tries when a link to a computer drops. */
  readonly backoffMs?: readonly number[];
  /** The ssh program for Add Over SSH (BLG-781), and the home folder whose ssh config lists hosts. */
  readonly ssh?: string;
  readonly home?: string;
  /** How long to wait for the pictures a computer prints over SSH. */
  readonly sshFingerprintMs?: number;
  /** On a computer: Update It, waiting for its runs or asking first (versions.ts, BLG-777). */
  readonly updater?: ComputerUpdater;
  /** On a device with the app: its window runs the app's updater for Update It (app-update.ts, BLG-1433). */
  readonly appUpdate?: AppUpdateBridge;
  /** On a computer: Set Up from your app or phone (setup.ts, BLG-1408): installs and sign-ins, one run at a time. */
  readonly setUp?: (ask: SetupAsk) => Promise<SetupRun>;
  /** On a computer: keep a new name or icon your app gave it (its own settings, BLG-780). */
  readonly setLook?: (look: { readonly name?: string; readonly icon?: MachineIcon }) => void;
  /** This computer's icon as its own settings keep it (BLG-1442): said with its name on every sync. */
  readonly icon?: () => MachineIcon | undefined;
  /** On a computer: an app of yours opened a tunnels link (its dev servers, BLG-802; its shared ports, BLG-804). */
  readonly tunnels?: (socket: MessageSocket) => void;
  /** On the computer that is you: another computer of yours opened its team-ups relay (core/team/account.ts, BLG-1476). */
  readonly teamRelay?: (socket: MessageSocket, cert: DeviceCert) => void;
  /** In the app: a screen of yours made a worktree on a computer (the .env ask, BLG-800). */
  readonly onWorktree?: (machineId: string, workspaceId: string) => void;
  /** Your settings, the same on every device of yours (sync.ts, BLG-805): they ride every sync. */
  readonly settings?: SettingsSync;
  /** Your projects' .env files, the same on your devices with the app (env-sync.ts, BLG-1418): they ride every sync. */
  readonly envSync?: EnvSync;
  /** Your Always On (always-on.ts, BLG-796): handovers on a link, where you are, and your network shown through the link. */
  readonly alwaysOn?: MachinesAlwaysOn;
  readonly log?: (line: string) => void;
}

/** What the device set needs of Always On (always-on.ts). */
export interface MachinesAlwaysOn {
  /** An app of yours opened a link for a handover. */
  serve(socket: MessageSocket, cert: DeviceCert, hello: string): void;
  /** Your Always On's id, when it isn't this install. */
  at(): string | undefined;
  /** On your Always On: its friends network now, for your app to show. */
  net(): MachineSync['net'];
  /** In your app: your Always On's network, as it said. */
  mirror(net: NonNullable<MachineSync['net']>): void;
}

interface Joining {
  readonly offer: Promise<ComputerOffer>;
  readonly done: Promise<MachineRecord>;
  decide?: (yes: boolean) => void;
}

export class Machines {
  readonly keys: DeviceKeys;
  readonly set: DeviceSet;
  readonly book: MachineBook;
  readonly pairing: ComputerPairing;
  private readonly nearby: Nearby;
  /** Screens of this app on your computers (/machine/<id>, BLG-775). */
  readonly door: MachineDoor;
  /** Messages waiting for a computer that's offline (BLG-1333). */
  readonly outbox: MachineOutbox;
  /** The computers' files your screens read, kept on this Mac (files.ts, BLG-791): cleared for a computer forgotten. */
  readonly files: FileCache;
  /** Local copies of the computers' files you used or that a chat posted (copies.ts, BLG-1417): cleared for a computer forgotten. */
  readonly copies: FileCopies;
  /** Each computer's last state on this Mac (cache.ts, BLG-792): cleared for a computer forgotten. */
  readonly states: StateCache;
  /** Push tokens of your set's phones paired elsewhere (BLG-850). */
  private readonly pushes: PhonePushes;
  /** Links open per device key, both ways (an app driving this computer, this app driving one): cut at once when it's forgotten. */
  private readonly links = new Map<string, Set<MessageSocket>>();
  private joining?: Joining;
  private readonly invite: InviteHost;
  /** The device that typed this app's invite code (BLG-1404), and how adding it goes. */
  private arrival?: { readonly name: string; readonly platform: MachinePlatform; offer?: ComputerOffer; problem?: string };
  /** A pairing opened over SSH, while it waits for your Join (BLG-781). */
  private ssh?: SshPairing;
  /** The host of the pairing opened over SSH, kept on the computer once it's added. */
  private sshHost?: string;
  private readonly offs: Array<() => void> = [];
  private readonly pending = new Set<string>();
  private retry?: NodeJS.Timeout;
  private poller?: NodeJS.Timeout;
  private readonly live = new Map<string, Live>();
  /** When each device of yours last answered a sync (BLG-799: how long your Always On has been silent). */
  private readonly heard = new Map<string, number>();
  private stopped = false;
  readonly platform: MachinePlatform;

  constructor(private readonly opts: MachinesOptions) {
    this.keys = opts.keys ?? loadDeviceKeys(path.join(opts.dir, 'device-key.json'));
    this.set = new DeviceSet({ file: path.join(opts.dir, 'device-set.json'), keys: this.keys, identity: opts.identity, standby: (owner) => standbyIdentity(opts.dir, owner) });
    this.book = new MachineBook(path.join(opts.dir, 'machines.json'));
    this.pushes = new PhonePushes(path.join(opts.dir, 'phone-push.json'));
    this.platform = opts.platform ?? platformHere();
    this.files = new FileCache({ dir: path.join(opts.dir, 'cache', 'computer-files'), ...(opts.log ? { log: opts.log } : {}) });
    this.copies = new FileCopies({ dir: path.join(opts.dir, 'cache', 'computer-copies'), ...(opts.log ? { log: opts.log } : {}) });
    this.states = new StateCache({ dir: path.join(opts.dir, 'cache', 'computer-state'), ...(opts.log ? { log: opts.log } : {}) });
    this.outbox = new MachineOutbox(path.join(opts.dir, OUTBOX_FILE), { ...(opts.log ? { log: opts.log } : {}) });
    this.door = new MachineDoor(this, { files: this.files, states: this.states, outbox: this.outbox, ...(opts.backoffMs ? { backoffMs: opts.backoffMs } : {}), ...(opts.log ? { log: opts.log } : {}), ...(opts.onWorktree ? { onWorktree: opts.onWorktree } : {}) });
    this.nearby = new Nearby({ ...(opts.log ? { log: opts.log } : {}), ...opts.nearby });
    this.invite = new InviteHost({
      node: opts.node,
      ...(opts.relay ? { relay: opts.relay } : {}),
      ...(opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(opts.ttlMs ? { ttlMs: opts.ttlMs } : {}),
      onChange: () => this.changed(),
      onArrival: (a) => this.arrived(a),
      ...(opts.log ? { log: opts.log } : {}),
    });
    this.pairing = new ComputerPairing({
      node: opts.node,
      identity: opts.identity,
      set: this.set,
      keys: this.keys,
      address: opts.address,
      name: opts.name,
      platform: this.platform,
      version: opts.version,
      onChange: () => {
        // The pairing closed: it is no longer said to be here.
        if (!this.pairing.isOpen) this.nearby.announce(undefined);
        this.changed();
      },
      // The app that added it: where to reach it back with what's forgotten here.
      onJoined: (hello) => {
        if (hello.address) this.book.add({ cert: hello.app, address: hello.address, relays: hello.relay ? [hello.relay] : [], name: hello.name, pairedAt: Date.now(), lastSeen: Date.now() });
        this.opts.log?.(`machines: joined ${hello.name}'s devices`);
      },
      screen: opts.screen ?? (() => hasScreen()),
      // Joined as a peer: your identity is kept as the standby copy, and your network stays on the app that added it.
      onPeer: (standby, adder) => this.keepStandby(standby, adder),
      ...(opts.ttlMs ? { ttlMs: opts.ttlMs } : {}),
      ...(opts.relay ? { relay: opts.relay } : {}),
      relayUrl: opts.relayUrl,
      ...(opts.refuseDirect ? { refuseDirect: true } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    });
  }

  start(): void {
    this.offs.push(
      this.opts.devices.onChange(() => this.phonesChanged()),
      this.set.onChange(() => {
        this.followCerts();
        this.changed();
        this.syncAll();
      }),
    );
    // One of your devices from its first start (BLG-1349): an app that holds your identity is signed in its own
    // set, so a copy of this folder (Migration Assistant) knows the device it came from after Make It One of My Devices.
    if (this.appHere() && !this.set.self()) this.set.appCert(this.opts.name(), this.platform);
    this.phonesChanged();
    // A setting changed here (or taken from one device, for the others): every device of yours hears now.
    this.opts.settings?.start({
      self: () => ({ id: hex(this.keys.device.publicKey).slice(0, 16), name: this.opts.name() }),
      push: () => this.syncAll(),
      // Your devices with the app keep your variables in step with no ask (BLG-1418).
      secretsAlso: (id) => {
        const r = this.book.get(id);
        return Boolean(r && this.sameEnvWith(r.cert));
      },
    });
    this.opts.envSync?.start(() => ({ id: hex(this.keys.device.publicKey).slice(0, 16), name: this.opts.name() }));
    // What changed while this install was off reaches the others now.
    if (this.book.all().length) this.syncAll();
    // The app asks its computers what they have free, now and every 30 s.
    this.poller = setInterval(() => void this.poll(), this.opts.pollMs ?? POLL_MS);
    this.poller.unref();
    void this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.nearby.stop();
    void this.invite.cancel();
    for (const off of this.offs.splice(0)) off();
    this.opts.settings?.stop();
    clearTimeout(this.retry);
    clearInterval(this.poller);
    this.door.closeAll('Beluga is shutting down');
    await Promise.all([this.states.flush(), this.files.flush()]);
    for (const set of this.links.values()) for (const s of set) s.close(1001, 'Beluga is shutting down');
    this.joining?.decide?.(false);
    // An Add Over SSH still open: its `ssh … beluga pair --computer` ends with us, not when the pairing there expires.
    this.ssh?.stop();
    this.ssh = undefined;
    await this.pairing.cancel('Beluga on this computer is shutting down');
  }

  // ---- what the companion host asks (its firewall, its node)

  /**
   * A device of yours that may come in on the companion address: an app or a peer (to drive or to
   * sync), a computer (to sync), or a new device of yours introducing itself (BLG-1335).
   */
  admit(linkHex: string): DeviceCert | undefined {
    return this.set.admit(linkHex, ['app', 'peer', 'computer']) ?? this.introCert(linkHex);
  }

  /**
   * Whether `cert`'s device may drive this install (BLG-1334): this install does work for your
   * devices (a computer, or a peer), and the other one is an app or a peer of your set. A computer
   * never drives.
   */
  mayDrive(cert: DeviceCert): boolean {
    const self = this.set.self();
    const servesHere = Boolean(self && isDriven(self) && this.set.holds(self));
    return servesHere && roleOf(cert) === 'app' && this.set.holds(cert) && cert.device !== self?.device;
  }

  /** A phone of your set coming in on the companion address (BLG-809): it gets the phone's door and limits, never an app's. */
  phone(linkHex: string): DeviceCert | undefined {
    return this.set.admit(linkHex, ['phone']);
  }

  /** The phones of your set that still hold (a computer names them in its relay record). */
  phones(): readonly DeviceCert[] {
    return this.set.devices().filter((c) => roleOf(c) === 'phone');
  }

  /** Where to push to a phone of your set paired elsewhere (BLG-850): its token, kept while it's in your set. */
  keepPush(id: string, push: Parameters<PhonePushes['set']>[1]): void {
    if (this.phones().some((c) => deviceId(c) === id)) this.pushes.set(id, push);
  }

  pushOf(id: string): ReturnType<PhonePushes['get']> {
    return this.phones().some((c) => deviceId(c) === id) ? this.pushes.get(id) : undefined;
  }

  /** How Set Up goes on a computer, as this app follows it (setup-registry.ts sets it once one starts, BLG-1408). */
  setupLineOf?: (id: string) => string | undefined;

  /** Your computers as your phones dial them (BLG-809): the `computers` frame, with each one's Runs on line for `runtime` (BLG-810). */
  forPhones(runtime = 'claude'): PhoneComputer[] {
    const at = this.opts.alwaysOn?.at();
    const views = new Map(this.list().map((m) => [m.id, m]));
    return phoneComputers(this.computers(), {
      ...(at ? { alwaysOn: at } : {}),
      standsIn: this.computers().map((r) => deviceId(r.cert)).filter((id) => this.standsIn(id)),
      words: (id) => {
        const m = views.get(id);
        return m ? runsOnWords(m, runtime) : undefined;
      },
      // Set Up (BLG-1408): what it would do there, and a run going there now.
      setup: (id) => {
        const notReady = itemsWords(notReadyOf(views.get(id)?.info).map((n) => n.item));
        const line = this.setupLineOf?.(id);
        return { ...(notReady ? { notReady } : {}), ...(line ? { setup: line } : {}) };
      },
      look: (id) => {
        const info = this.live.get(id)?.info;
        return info ? { ...(info.name ? { name: info.name } : {}), ...(info.icon ? { icon: info.icon } : {}), ...(info.kind ? { kind: info.kind } : {}), ...(info.distro ? { distro: info.distro } : {}) } : undefined;
      },
    });
  }

  /** Your computers may have changed for your phones: one joined, went, moved or was renamed. */
  onComputers(listener: () => void): () => void {
    const offs = [this.book.onChange(listener), this.set.onChange(listener)];
    return () => offs.forEach((off) => off());
  }

  /**
   * The node must run: a pairing is open, a join is under way, there are devices to keep in step, or
   * this is a Mac or PC with the app that holds your identity (a copy of it, made one of your devices,
   * dials it there first: BLG-1349).
   */
  wanted(): boolean {
    return this.pairing.isOpen || this.invite.info() !== undefined || this.joining !== undefined || this.book.all().length > 0 || this.set.devices().some((c) => roleOf(c) !== 'phone' && c.device !== this.set.self()?.device) || this.appHere();
  }

  /** An app with a screen that holds your identity, not the demo. */
  private appHere(): boolean {
    return !this.opts.demo && this.set.holdsIdentity && (this.opts.screen ?? hasScreen)();
  }

  /**
   * This install adds new devices of yours (BLG-1430): an app with a screen, not the demo, that holds your
   * identity or keeps its standby copy (any Mac or PC of yours with the app). Each signs in its own set
   * and the others take it, as two holders do (controllers.ts merge).
   */
  addsHere(): boolean {
    return !this.opts.demo && this.set.signs && (this.opts.screen ?? hasScreen)();
  }

  /**
   * Why this install can't add a device (it keeps no copy of your identity), in words: which device of
   * yours holds it, whether that one answers now, and what to do.
   */
  private cantAddWords(): string {
    const at = this.opts.alwaysOn?.at();
    const holder = at ? this.book.get(at) : undefined;
    if (!holder) return `This device doesn’t keep a copy of your identity, so it can’t sign a new device in. Add it from the Beluga you set up first.`;
    const status = this.view(holder).status;
    if (status === 'offline') return `${holder.name} holds your identity and is offline now, so ${THIS_COMPUTER} can’t sign a new device in. Open Beluga on ${holder.name} (or wake it), then add the device from there.`;
    return `${holder.name} holds your identity, and ${THIS_COMPUTER} keeps no copy of it: add the new device from ${holder.name}.`;
  }

  keyPairs(): readonly KeyPair[] {
    return this.pairing.keyPairs();
  }

  /**
   * A device of yours came in: to keep the set in step (it says its `devset`, hears ours, and the
   * link closes), or, an app of yours, to drive this computer (its first frame is a hello, BLG-775).
   */
  accept(stream: NoiseSocket, cert: DeviceCert): void {
    const socket = fromStream(stream, { maxBytes: MAX_LINK_BYTES, open: true, compress: true });
    socket.on('error', () => undefined);
    const timer = setTimeout(() => socket.terminate(), SYNC_TIMEOUT_MS);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    socket.once('message', async (text) => {
      const frame = parseSync(text);
      if (this.intros.has(cert)) {
        clearTimeout(timer);
        return this.introduced(socket, frame);
      }
      if (!frame && isAlwaysOnHello(text)) {
        clearTimeout(timer);
        if (!this.opts.alwaysOn) return socket.close(4001, 'No Always On here');
        this.track(cert.device, socket);
        return this.opts.alwaysOn.serve(socket, cert, text);
      }
      if (!frame && isTeamRelayHello(text)) {
        clearTimeout(timer);
        if (!this.opts.teamRelay) return socket.close(4001, 'No team-ups here');
        this.track(cert.device, socket);
        return this.opts.teamRelay(socket, cert);
      }
      if (!frame && isTunnelsHello(text)) {
        clearTimeout(timer);
        if (roleOf(cert) !== 'app' || !this.opts.tunnels) return socket.close(4001, 'No tunnels here');
        this.track(cert.device, socket);
        return this.opts.tunnels(socket);
      }
      if (!frame) {
        clearTimeout(timer);
        return this.drive(socket, text, cert);
      }
      this.book.update(deviceId(cert), { lastSeen: Date.now() });
      // Heard from it: a computer standing by for your app that syncs with it waits while it's up (BLG-1440).
      this.heard.set(deviceId(cert), Date.now());
      this.merged(this.set.merge(frame));
      // It may have been forgotten by what it just said (or before): it hears so and goes.
      if (!this.admit(cert.link)) return socket.close(4010, 'This device was forgotten');
      this.learn(cert, frame.reach);
      this.learnOthers(cert, frame.others);
      this.takeStandby(cert, frame.standby);
      this.takeMe(cert, frame.me);
      this.takeSettings(cert, frame);
      await this.takeEnv(cert, frame);
      if (!socket.isOpen) return;
      // An app of yours asking what this computer has free hears it too (BLG-778).
      const wantsInfo = frame.want?.includes('info') && roleOf(cert) === 'app' && this.opts.info;
      const info = wantsInfo ? await this.opts.info!().catch((err: unknown) => void this.opts.log?.(`machines: couldn't say what's free: ${String(err)}`)) : undefined;
      if (!socket.isOpen) return;
      // Update It from an app of yours (BLG-777): it says what it does (now, once idle, or what runs).
      const updated = frame.want?.includes('update') && frame.update && roleOf(cert) === 'app' ? await this.updateHere(frame.update.mode) : undefined;
      // Set Up from an app of yours (BLG-1408): what it asked, answered with the run here, or why not in words.
      let setupError: string | undefined;
      const setupRun = frame.want?.includes('setup') && frame.setup && roleOf(cert) === 'app' && this.opts.setUp ? await this.opts.setUp(frame.setup).catch((err: unknown) => void (setupError = (err instanceof Error ? err.message : String(err)).slice(0, 500))) : undefined;
      // Renamed, or a new icon, from an app of yours: kept here, so every device shows it.
      const renamed = frame.look && roleOf(cert) === 'app' && (frame.look.name || frame.look.icon);
      if (renamed) this.opts.setLook?.(frame.look!);
      const fresh = frame.look && wantsInfo ? await this.opts.info!().catch(() => undefined) : info;
      if (!socket.isOpen) return;
      // Your app showing the network this computer runs as your Always On (BLG-796).
      const net = frame.want?.includes('net') && roleOf(cert) === 'app' ? this.opts.alwaysOn?.net() : undefined;
      // It says it runs the app: an app of yours that added it as a computer makes it a peer (BLG-1409).
      // Its app updates from your other device (BLG-1433), and how that goes now.
      const said = fresh && this.screenHere() ? { ...fresh, screen: true as const, ...this.appUpdateFrame() } : fresh;
      const env = await this.envFor(cert);
      if (!socket.isOpen) return;
      const answer: MachineSync = { ...this.set.syncFrame(), ...this.reachFrame(), ...this.meFrame(), ...this.othersFor(cert), ...this.settingsFor(cert), ...env, ...(said ? { info: said } : {}), ...(updated ? { updated } : {}), ...(setupRun ? { setupRun } : {}), ...(setupError ? { setupError } : {}), ...(net ? { net } : {}) };
      socket.send(JSON.stringify(answer));
      socket.close(1000);
      // Renamed from another device of yours (BLG-1442): the rest of your devices hear it now, not at their next look.
      if (renamed) this.syncAll();
    });
  }

  /**
   * An app of yours drives this computer (BLG-775): its hello goes to the daemon's door as a screen
   * of kind `machine`. Another protocol is said in plain words, and which side to update.
   */
  private drive(socket: MessageSocket, text: string, cert: DeviceCert): void {
    const hello = parseClientFrame(text);
    if (hello?.t !== 'hello' || !this.mayDrive(cert)) return socket.close(4001, 'Expected the device set or a hello');
    // You said your other devices don't run work here (BLG-1338): said in words, and nothing more.
    if (!this.othersRunHere()) {
      socket.send(encodeFrame({ t: 'bye', reason: `${this.opts.name()} doesn’t run work from your other devices: turn on Let My Other Devices Run Work Here in its Settings.` }));
      return socket.close(4003, 'Not running work from other devices');
    }
    if (hello.ipc !== IPC_VERSION) {
      const name = this.opts.name();
      const older = hello.ipc > IPC_VERSION;
      const reason = older ? `${name} runs an older Beluga (${this.opts.version}) than your app: Update It runs \`beluga update\` there, then it connects.` : `${name} runs a newer Beluga (${this.opts.version}) than your app: update your app to drive it.`;
      socket.send(encodeFrame({ t: 'bye', reason, update: older ? 'computer' : 'app' }));
      return socket.close(4004, 'Another protocol');
    }
    if (!this.opts.adopt) return socket.close(1013, 'Beluga is starting');
    this.track(cert.device, socket);
    this.opts.adopt(socket, text, { kind: 'device', id: deviceId(cert), name: cert.name });
  }

  /** Keep a link under its device key while it's open (a forget closes it at once). */
  private track(device: string, socket: MessageSocket): void {
    const set = this.links.get(device) ?? new Set<MessageSocket>();
    set.add(socket);
    this.links.set(device, set);
    socket.once('close', () => {
      set.delete(socket);
      if (!set.size && this.links.get(device) === set) this.links.delete(device);
    });
  }

  /** Close every open link to or from a device: with `code`, or dropped at once without (as a lost network). */
  closeLinks(device: string, code?: number, reason?: string): void {
    for (const s of [...(this.links.get(device) ?? [])]) {
      if (code === undefined) s.terminate();
      else s.close(code, reason);
    }
  }

  /** A device this app may drive: a computer or a peer of yours (BLG-1334), signed in, not forgotten, not this install. */
  drives(r: MachineRecord): boolean {
    return isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== this.set.self()?.device && this.isApp();
  }

  /** This install is an app of yours: it holds your identity, or it did and handed it to your Always On (BLG-796). */
  isApp(): boolean {
    if (this.set.holdsIdentity) return true;
    const self = this.set.self();
    return Boolean(self && roleOf(self) === 'app' && this.set.holds(self) && self.owner === this.set.owner().peerId);
  }

  /** A fresh end-to-end link to a device of yours (direct, LAN or relay, whichever opens first); `keyPair`: another than this install's link key. */
  async openLink(r: MachineRecord, keyPair: KeyPair = this.keys.link as KeyPair): Promise<MessageSocket> {
    const node = this.opts.refuseDirect ? undefined : await this.opts.node();
    const dialed = await dialMac({
      ...(node ? { node } : {}),
      target: Buffer.from(r.address, 'hex'),
      keyPair,
      relays: r.relays,
      openRelay: this.opts.openRelay ?? nodeOpenRelay,
      timeoutMs: SYNC_TIMEOUT_MS,
      ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
      ...(this.opts.refuseDirect ? { noP2p: true } : {}),
    });
    if (dialed.relay && !r.relays.includes(dialed.relay)) this.book.update(deviceId(r.cert), { relays: [dialed.relay, ...r.relays].slice(0, 4) });
    const socket = fromStream(dialed.stream as unknown as Duplex, { maxBytes: MAX_LINK_BYTES, open: true, compress: true });
    socket.on('error', () => undefined);
    this.track(r.cert.device, socket);
    return socket;
  }

  // ---- the API (machine-handlers.ts)

  /**
   * On a computer: open a pairing for an app to join it. `nearby` (the welcome's I Already Use Beluga,
   * BLG-1398): also say so on the local network, and join only after Allow here (pairAllow).
   */
  async pairStart(how: { readonly nearby?: boolean } = {}): Promise<ComputerPairingInfo> {
    const info = await this.pairing.start({ confirm: how.nearby === true });
    if (how.nearby && !this.opts.demo) this.nearby.announce({ id: newNearbyId(), name: this.opts.name().slice(0, 64) || 'Computer', platform: this.platform, link: info.link });
    return info;
  }

  /** Allow here: the device of yours that found this one may add it. */
  pairAllow(): ComputerPairingInfo | undefined {
    this.pairing.allow();
    return this.pairing.info();
  }

  /** Not me: the device that found this one hears no. */
  pairDecline(): Promise<void> {
    return this.pairing.decline();
  }

  /** In the app: new devices nearby that wait to join (on every Mac or PC of yours that adds devices, BLG-1430). */
  nearbyList(): NearbyView[] {
    if (!this.addsHere() || this.pairing.isOpen) return [];
    return this.nearby.list();
  }

  /** Add one listed nearby: dial its pairing, as with its link, and offer three sets of pictures to pick from. */
  async nearbyAdd(id: string): Promise<ComputerOffer> {
    const link = this.nearby.linkOf(id);
    if (!link) throw new Error('That device isn’t nearby any more. Open I Already Use Beluga on it again.');
    try {
      const offer = await this.joinStart(link);
      return { ...offer, choices: pictureChoices(offer.fingerprint) };
    } catch (err) {
      if (!(err instanceof DialError)) throw err;
      // What was tried and what the DHT said, so the next "isn't answering" says why.
      const r = err.report;
      this.opts.log?.(`machines: couldn't reach a device nearby: ${r.tried.map((t) => `${t.way} ${t.outcome}`).join(', ') || 'nothing tried'}; dht ${r.dht}, found ${r.found}`);
      throw new Error(NEARBY_NOT_ANSWERING);
    }
  }

  pairStatus(): { open?: ComputerPairingInfo; last?: ComputerPairingEnd; owner: { peerId: string; self: boolean; adds: boolean; why?: string }; ownFriends?: number } {
    const open = this.pairing.info();
    const last = this.pairing.last();
    const owner = this.set.owner();
    // The demo has no screen check: there it adds whenever it signs.
    const adds = this.opts.demo ? this.set.signs : this.addsHere();
    // Friends of this computer's own identity (BLG-1477): joining warns that they follow you to the account.
    const friends = (readJson(path.join(this.opts.dir, 'friends.json')) as { friends?: unknown } | undefined)?.friends;
    const ownFriends = open && Array.isArray(friends) ? friends.length : 0;
    return { ...(open ? { open } : {}), ...(last ? { last } : {}), owner: { peerId: owner.peerId, self: this.set.holdsIdentity, adds, ...(adds ? {} : { why: this.cantAddWords() }) }, ...(ownFriends ? { ownFriends } : {}) };
  }

  pairCancel(): Promise<void> {
    return this.pairing.cancel();
  }

  /**
   * In the app: show a code for the new device to type (BLG-1404), the other way round from typing its
   * code here. When it is typed there, the new device's pairing is dialed as with its own code.
   */
  async inviteStart(): Promise<InviteInfo> {
    if (!this.set.signs) throw new Error(this.cantAddWords());
    this.arrival = undefined;
    return this.invite.start();
  }

  inviteStatus(): { open?: InviteInfo; arrived?: { name: string; platform: MachinePlatform; offer?: ComputerOffer; problem?: string } } {
    const open = this.invite.info();
    const a = this.arrival;
    return { ...(open ? { open } : {}), ...(a ? { arrived: { name: a.name, platform: a.platform, ...(a.offer ? { offer: a.offer } : {}), ...(a.problem ? { problem: a.problem } : {}) } } : {}) };
  }

  async inviteCancel(): Promise<void> {
    this.arrival = undefined;
    await this.invite.cancel();
  }

  private arrived(a: InviteArrival): void {
    const arrival: { name: string; platform: MachinePlatform; offer?: ComputerOffer; problem?: string } = { name: a.name, platform: a.platform };
    this.arrival = arrival;
    this.changed();
    void this.joinStart(a.link).then(
      (offer) => {
        if (this.arrival === arrival) arrival.offer = offer;
        this.changed();
      },
      (err: unknown) => {
        if (this.arrival === arrival) arrival.problem = err instanceof Error ? err.message : String(err);
        this.changed();
      },
    );
  }

  /** On the new device: type your app's code; this device's open pairing (I Already Use Beluga) goes to it. */
  async inviteUse(typed: string): Promise<void> {
    const open = this.pairing.info();
    if (!open?.confirm) throw new Error('Click I Already Use Beluga first, then type the code.');
    const node = this.opts.refuseDirect ? undefined : await this.opts.node();
    await useInvite({
      ...(node ? { node } : {}),
      typed,
      link: open.link,
      name: this.opts.name(),
      platform: this.platform,
      keyPair: this.keys.link,
      openRelay: this.opts.openRelay ?? nodeOpenRelay,
      ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
      ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
    });
  }

  /**
   * In the app: dial a computer's pairing (its link or code) and resolve with what it says about
   * itself and the four pictures, once it answers. Then joinApprove or joinCancel.
   */
  joinStart(ticket: string): Promise<ComputerOffer> {
    this.sshHost = undefined;
    if (this.joining) this.joining.decide?.(false);
    // Any Mac or PC of yours adds devices (BLG-1430): it signs with your identity, or its standby copy of it.
    const you = this.set.signer();
    if (!you) return Promise.reject(new Error(this.cantAddWords()));
    let offered!: (o: ComputerOffer) => void;
    let failed!: (err: unknown) => void;
    const offer = new Promise<ComputerOffer>((res, rej) => ((offered = res), (failed = rej)));
    const joining: Joining = { offer, done: Promise.resolve(undefined as never) };
    const app = this.set.appCert(this.opts.name(), this.platform);
    const relay = this.opts.relayUrl();
    let address: string | undefined;
    try {
      address = this.opts.address();
    } catch {
      address = undefined;
    }
    const decision = new Promise<boolean>((res) => (joining.decide = res));
    const done = (async () => {
      const node = this.opts.refuseDirect ? undefined : await this.opts.node();
      return joinComputer({
        ...(node ? { node } : {}),
        ticket,
        set: this.set,
        keys: this.keys,
        app,
        you,
        becomePeer: () => this.set.appCert(this.opts.name(), this.platform, { peer: true }),
        ...(address ? { address } : {}),
        ...(relay ? { relay } : {}),
        decide: (o) => (offered(o), decision),
        openRelay: this.opts.openRelay ?? nodeOpenRelay,
        ...(this.opts.staggerMs !== undefined ? { staggerMs: this.opts.staggerMs } : {}),
        ...(this.opts.refuseDirect ? { refuseDirect: true } : {}),
      });
    })().then(
      ({ record }) => {
        this.book.add(record);
        return record;
      },
      (err: unknown) => {
        failed(err);
        throw err;
      },
    );
    done.catch(() => undefined).finally(() => {
      if (this.joining === joining) {
        this.joining = undefined;
        this.changed();
      }
    });
    this.joining = Object.assign(joining, { done });
    this.changed();
    return offer;
  }

  /** You compared the pictures and said Join: the computer is signed in and kept. */
  async joinApprove(): Promise<MachineView> {
    const j = this.joining;
    if (!j?.decide) throw new Error('No computer is waiting to be added');
    await j.offer;
    j.decide(true);
    this.arrival = undefined;
    const record = await j.done;
    const host = this.sshHost;
    this.sshHost = undefined;
    if (!host) return this.view(record);
    this.book.update(deviceId(record.cert), { ssh: host });
    return this.view(this.book.get(deviceId(record.cert)) ?? record);
  }

  async joinCancel(): Promise<void> {
    this.arrival = undefined;
    const j = this.joining;
    if (j) {
      j.decide?.(false);
      await j.done.catch(() => undefined);
    }
    this.ssh?.stop();
    this.ssh = undefined;
  }

  /** The hosts your ssh config names, for Add Over SSH to offer. */
  sshHosts(): string[] {
    return listSshHosts(this.opts.home);
  }

  /**
   * Add Over SSH (BLG-781): Beluga installed and started on `host` when it isn't, a pairing opened
   * there, and joined from here; resolves with the computer's offer as joinStart does, once the
   * pictures it printed over SSH match the link's. Then joinApprove or joinCancel.
   */
  async sshPairStart(host: string): Promise<ComputerOffer> {
    this.ssh?.stop();
    const pairing = await openSshPairing(host, { ssh: this.opts.ssh ?? 'ssh', ...(this.opts.sshFingerprintMs ? { fingerprintWaitMs: this.opts.sshFingerprintMs } : {}), step: (t) => this.opts.log?.(`machines: ${t}`) });
    if (this.stopped) {
      pairing.stop();
      throw new Error('Beluga is shutting down');
    }
    this.ssh = pairing;
    void pairing.ended.then(() => {
      if (this.ssh === pairing) this.ssh = undefined;
    });
    let offer: ComputerOffer;
    try {
      offer = await this.joinStart(pairing.link);
      this.sshHost = host;
    } catch (err) {
      pairing.stop();
      throw err;
    }
    const there = await pairing.fingerprint();
    if (there !== undefined && there !== offer.fingerprint) {
      await this.joinCancel();
      throw new Error(`The pictures ${offer.name} printed over SSH aren’t the ones its link showed: nothing was added. Try again.`);
    }
    return { ...offer, ...(there ? { sshChecked: true } : {}) };
  }

  /** This install as Run New Work On reads it (run-on.ts): your app or one of your computers, its id, the computers it knows. */
  runOnDevice(): RunOnDevice {
    const self = this.set.self();
    return { role: self && roleOf(self) === 'computer' ? 'computer' : 'app', id: hex(this.keys.device.publicKey).slice(0, 16), computers: this.list().map((m) => m.id) };
  }

  /** What this install is called (its own name, as its computers know it). */
  hereName(): string {
    return this.opts.name();
  }

  /** The computers and peers this app drives (on a peer: every other peer and computer of yours it knows an address for). */
  list(): MachineView[] {
    const at = this.opts.alwaysOn?.at();
    // The demo's Always On is wherever Make Always On last put it.
    const demo = (this.opts.demo?.() ?? []).map(({ alwaysOn, ...m }) => ((this.opts.alwaysOn ? m.id === at : alwaysOn) ? { ...m, alwaysOn: true } : m));
    return [...this.computers().map((r) => this.view(r)), ...demo];
  }

  private computers(): MachineRecord[] {
    const self = this.set.self()?.device;
    return this.book.all().filter((r) => isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== self);
  }

  /** Ask every computer what it has free (and swap sets on the way); one that doesn't answer is offline. */
  /** Update It, here on the computer. */
  private updateHere(mode: UpdateMode): Promise<UpdateAnswer> {
    if (!this.opts.updater) return Promise.resolve({ state: 'unsupported', running: [], message: `${this.opts.name()} can't update itself from your app: run \`beluga update\` there.` });
    return this.opts.updater.request(mode);
  }

  /**
   * Update It on one of your computers (BLG-777): `ask` says what runs there and updates only if
   * nothing does; `when-idle` updates once nothing runs; `now` stops what runs. It works across
   * protocol versions (the set's link, not the app protocol).
   */
  /**
   * Rename a computer or pick its icon (BLG-780): sent to it and kept there, so every device of
   * yours shows the same; this app shows it at once.
   */
  async look(id: string, look: { name?: string; icon?: MachineIcon }): Promise<MachineView | HereLook> {
    if (id === 'here' || id === this.here().id) return this.lookHere(look);
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const sent = Date.now();
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['info'], look } satisfies MachineSync));
    if (!answer) throw new Error(`${r.name} didn't answer: try again when it's online`);
    if (answer.info) this.live.set(id, { at: Date.now(), ok: true, rttMs: Date.now() - sent, info: answer.info });
    this.keepLook(id, answer.info);
    // Your phones and the renamed computer's other devices hear the new name now (BLG-1442).
    this.changed();
    return this.view(this.book.get(id)!);
  }

  /** This computer as Your Computers shows it in its own row (BLG-1442): its id, name and icon. */
  here(): HereLook {
    const icon = this.opts.icon?.();
    return { id: this.selfId(), name: this.opts.name(), ...(icon ? { icon } : {}) };
  }

  private selfId(): string {
    const self = this.set.self();
    return self ? deviceId(self) : 'here';
  }

  /**
   * Rename this computer, or pick its icon, from its own app or your phone (BLG-1442): kept in its own
   * settings like a rename from another device, then said to every device of yours at once.
   */
  private lookHere(look: { name?: string; icon?: MachineIcon }): HereLook {
    if (!this.opts.setLook) throw new Error('This computer can’t be renamed from here');
    if (look.name || look.icon) {
      this.opts.setLook(look);
      this.changed();
      this.syncAll();
    }
    return this.here();
  }

  /** What a device of yours says it's called now (BLG-1442): its list row follows at once. */
  private takeMe(cert: DeviceCert, me: MachineSync['me']): void {
    if (!me || !this.set.holds(cert)) return;
    const id = deviceId(cert);
    const r = this.book.get(id);
    if (!r) return;
    const live = this.live.get(id);
    const sameIcon = (icon?: string): boolean => !me.icon || me.icon === icon;
    if (me.name === r.name && sameIcon(r.icon) && (!live?.info || (live.info.name === me.name && sameIcon(live.info.icon)))) return;
    this.book.update(id, { name: me.name, ...(me.icon ? { icon: me.icon } : {}) });
    if (live?.info) this.live.set(id, { ...live, info: { ...live.info, name: me.name, ...(me.icon ? { icon: me.icon } : {}) } });
    this.changed();
  }

  /** This computer's name and icon for the sync frame (BLG-1442). */
  private meFrame(): Pick<MachineSync, 'me'> {
    const name = this.opts.name().trim().slice(0, 64);
    if (!name) return {};
    const icon = this.opts.icon?.();
    return { me: { name, ...(icon ? { icon } : {}) } };
  }

  /** What a computer says it's called and looks like, kept here for when it's offline. */
  private keepLook(id: string, info: MachineInfo | undefined): void {
    const r = this.book.get(id);
    if (!r || !info) return;
    if ((info.name && info.name !== r.name) || (info.icon && info.icon !== r.icon)) this.book.update(id, { ...(info.name ? { name: info.name } : {}), ...(info.icon ? { icon: info.icon } : {}) });
    // How to wake it (BLG-1332), kept for when it sleeps; an older computer says nothing and keeps what was.
    if (info.nics?.length && JSON.stringify(info.nics) !== JSON.stringify(r.wake)) this.book.update(id, { wake: info.nics });
  }

  /**
   * Set Up on one of your computers (BLG-1408): start it, ask how it's going, paste Claude's code,
   * or stop. Over the set's link, so it works with no screen open there (from the phone too).
   */
  async setUp(id: string, ask: SetupAsk): Promise<SetupRun> {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['setup'], setup: ask } satisfies MachineSync));
    if (!answer) throw new Error(`${r.name} didn’t answer: try again when it’s online`);
    if (answer.setupError) throw new Error(answer.setupError);
    if (!answer.setupRun) throw new Error(`${r.name} can’t set itself up from here yet: update Beluga there first`);
    return answer.setupRun;
  }

  async update(id: string, mode: UpdateMode): Promise<UpdateAnswer> {
    // The demo's devices play it out (demo-scene.ts, BLG-1433).
    if (this.opts.demoUpdate && this.opts.demo?.().some((m) => m.id === id)) return this.opts.demoUpdate(id, mode);
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    const socket = await this.openLink(r);
    const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), want: ['update'], update: { mode } } satisfies MachineSync));
    if (!answer?.updated) throw new Error(`${r.name} didn't answer the update (it may run a Beluga from before Update It: run \`beluga update\` there)`);
    return answer.updated;
  }

  /** On a device with the app: its window says how the update your other device asked for goes (BLG-1433). */
  appUpdateReport(report: AppUpdateReport): void {
    if (!this.opts.appUpdate) throw new Error('This Beluga updates with `beluga update`, not its window');
    this.opts.appUpdate.report(report);
  }

  /** The computers an app update to protocol `ipc` would leave unable to connect, for the update sheet to offer to update first. */
  leftBehind(ipc: number): Array<Pick<MachineView, 'id' | 'name' | 'version'>> {
    return leftBehind(ipc, this.list().map((m) => ({ id: m.id, name: m.name, ...(m.version ? { version: m.version } : {}), ...(m.info?.ipc !== undefined ? { ipc: m.info.ipc } : {}) }))).map(({ id, name, version }) => ({ id, name, ...(version ? { version } : {}) }));
  }

  async poll(): Promise<void> {
    if (this.stopped || !this.isApp()) return;
    await Promise.all(
      this.computers().map(async (r) => {
        const id = deviceId(r.cert);
        const ok = await this.syncWith(r, true).catch(() => false);
        if (!ok) this.live.set(id, { ...this.live.get(id), at: Date.now(), ok: false, rttMs: undefined });
      }),
    );
  }

  /** When a device of yours last answered this install (since it started). */
  lastHeard(id: string): number | undefined {
    return this.heard.get(id);
  }

  /** Whether a computer of yours answers right now (a sync, BLG-799). */
  async reach(id: string): Promise<boolean> {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) return false;
    if (await this.syncWith(r, true).catch(() => false)) return true;
    // Asleep (BLG-1332): on the same network it's woken with a magic packet, then asked again while it comes up.
    const wake = this.opts.wake ?? wakeOnLan;
    if (!r.wake?.length || !(await wake(r.wake).catch(() => false))) return false;
    this.opts.log?.(`machines: woke ${r.name} on this network; asking it again`);
    for (const ms of this.opts.wakeRetryMs ?? WAKE_RETRY_MS) {
      await new Promise((done) => setTimeout(done, ms));
      if (this.stopped) return false;
      if (await this.syncWith(r, true).catch(() => false)) return true;
    }
    return false;
  }

  /** Every device of your set this install knows (`beluga computers`: who may drive it). */
  devicesInSet(): SetDeviceView[] {
    return this.set.views();
  }

  /** Forget a device of yours, from here: it's cut off here at once and on the others as the sync reaches them. */
  forget(id: string): { forgotten: string } {
    const cert = this.set.devices().find((c) => deviceId(c) === id);
    if (!cert) throw new Error('No device of yours has that id');
    this.set.forget(cert.device);
    this.merged([cert]);
    this.opts.settings?.forget(id);
    this.opts.envSync?.forget(id);
    this.outbox.drop(id);
    return { forgotten: cert.name };
  }

  // ---- keeping the set in step

  /** Devices cut off here: phones lose their link and certificate, computers leave the book. */
  private merged(cut: readonly DeviceCert[]): void {
    if (!cut.length) return;
    // A phone paired here loses its certificate; one of your set linked here (BLG-809) loses its link.
    for (const c of cut) if (roleOf(c) === 'phone') this.opts.removePhone(deviceId(c));
    this.pushes.keepOnly(new Set(this.phones().map((c) => deviceId(c))));
    // Every link to or from it closes now: a screen driving this computer, this app's screens on it.
    for (const c of cut) this.closeLinks(c.device, 4010, 'This device was forgotten');
    // Its files kept here go with it.
    for (const c of cut) void this.files.clear(deviceId(c));
    for (const c of cut) void this.states.clear(deviceId(c));
    for (const c of cut) void this.copies.clear(deviceId(c)).catch(() => undefined);
    this.book.drop(new Set(cut.map((c) => c.device)));
  }

  /** This Mac's phones changed: the set follows (the holder signs it again) and the others hear. */
  private phonesChanged(): void {
    this.set.setPhones(this.opts.devices.all().map((r) => r.cert));
  }

  /** The set or a pairing changed: the host re-checks its node, and the others hear of the set. */
  private changed(): void {
    if (this.stopped) return;
    this.opts.onChange?.();
  }

  /** Tell every device of yours with an address what this install knows now. */
  syncAll(): void {
    if (this.stopped) return;
    for (const r of this.book.all()) this.pending.add(deviceId(r.cert));
    void this.flush();
  }

  private flushing?: Promise<void>;

  /** One round of syncs at a time; what's asked meanwhile goes in the next. */
  private flush(): Promise<void> {
    if (this.flushing) return this.flushing.then(() => (this.pending.size ? this.flush() : undefined));
    this.flushing = this.round().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async round(): Promise<void> {
    const due = [...this.pending];
    this.pending.clear();
    const failed: string[] = [];
    await Promise.all(
      due.map(async (id) => {
        const r = this.book.get(id);
        if (!r || !this.set.holds(r.cert)) return;
        const ok = await this.syncWith(r).catch((err: unknown) => {
          this.opts.log?.(`machines: couldn't reach ${r.name} to sync: ${err instanceof Error ? err.message : String(err)}`);
          return false;
        });
        if (!ok) failed.push(id);
      }),
    );
    if (!failed.length || this.stopped) return;
    for (const id of failed) this.pending.add(id);
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.flush(), this.opts.retryMs ?? SYNC_RETRY_MS);
    this.retry.unref();
  }

  /** Dial one device of yours, swap device sets, merge its answer; `info`: ask a computer what it has free too. */
  async syncWith(r: MachineRecord, info = false): Promise<boolean> {
    // It doesn't know this install yet: the first sync introduces it, with your identity's key.
    const intro = r.introduce ? this.intro() : undefined;
    const socket = await this.openLink(r, intro?.pair);
    // Your Always On also says how your network is, for this app to show (BLG-796).
    const net = info && this.opts.alwaysOn?.at() === deviceId(r.cert);
    const env = await this.envFor(r.cert);
    const ask: MachineSync = { ...this.set.syncFrame(), ...this.reachFrame(), ...this.meFrame(), ...this.othersFor(r.cert), ...this.settingsFor(r.cert), ...env, ...(info ? { want: net ? ['info' as const, 'net' as const] : ['info' as const] } : {}) };
    const sent = Date.now();
    const answer = await exchange(socket, JSON.stringify(ask));
    if (!answer) return false;
    this.heard.set(deviceId(r.cert), Date.now());
    if (info) this.live.set(deviceId(r.cert), { at: Date.now(), ok: true, rttMs: Date.now() - sent, ...(answer.info ? { info: answer.info } : {}) });
    if (net && answer.net) this.opts.alwaysOn?.mirror(answer.net);
    this.keepLook(deviceId(r.cert), answer.info);
    this.takeMe(r.cert, answer.me);
    this.book.update(deviceId(r.cert), { lastSeen: Date.now() });
    this.merged(this.set.merge(answer));
    if (r.introduce && this.book.get(deviceId(r.cert))) this.book.update(deviceId(r.cert), { introduce: undefined });
    this.learn(r.cert, answer.reach);
    this.learnOthers(r.cert, answer.others);
    if (this.set.holds(r.cert)) {
      this.takeSettings(r.cert, answer);
      await this.takeEnv(r.cert, answer);
    }
    if (answer.info?.screen) await this.promote(deviceId(r.cert));
    return true;
  }

  // ---- a computer that has the app becomes a peer (BLG-1409)

  private readonly promoting = new Set<string>();

  /**
   * A computer of yours said it runs the app (a PC that joined before Beluga knew its app was there):
   * this app, which holds your identity, signs it again as a peer and hands it your identity as its
   * standby copy, as a pairing with the app does. From then on each lists and drives the other.
   */
  private async promote(id: string): Promise<void> {
    const r = this.book.get(id);
    if (!r || kindOf(r.cert) !== 'computer' || !this.set.holds(r.cert) || !this.appHere() || this.promoting.has(id)) return;
    this.promoting.add(id);
    try {
      this.set.appCert(this.opts.name(), this.platform, { peer: true });
      const cert = this.set.issue({ device: r.cert.device, link: r.cert.link, box: r.cert.box, name: r.name.slice(0, 64), platform: r.cert.platform, role: 'app' }, { peer: true });
      this.set.add(cert);
      this.opts.log?.(`machines: ${r.name} has the app; it's one of your devices now, not a computer you only drive`);
      const socket = await this.openLink(this.book.get(id) ?? r);
      const answer = await exchange(socket, JSON.stringify({ ...this.set.syncFrame(), ...this.reachFrame(), standby: identityPem(this.opts.identity) } satisfies MachineSync));
      if (answer) this.merged(this.set.merge(answer));
    } catch (err) {
      this.opts.log?.(`machines: couldn't make ${r.name} one of your devices yet: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.promoting.delete(id);
    }
  }

  /**
   * On a device made a peer (by a pairing, or later by promote): your identity kept as the standby
   * copy, and your network stays on the app that did it. A standby already kept stays as it is.
   */
  private keepStandby(standby: Identity, from: DeviceCert): void {
    saveIdentity(path.join(this.opts.dir, STANDBY_IDENTITY), standby);
    writeAlwaysOn(this.opts.dir, { v: 1, at: { id: deviceId(from), name: from.name }, since: Date.now() });
    this.opts.log?.(`machines: joined as one of your devices with the app; your network stays on ${from.name}`);
  }

  /** Your identity from an app of yours that made this computer a peer: kept once this install is a peer. */
  private takeStandby(from: DeviceCert, pem: string | undefined): void {
    if (!pem || roleOf(from) !== 'app' || !this.set.holds(from) || !this.set.isPeer || this.set.holdsIdentity) return;
    const owner = this.set.owner().peerId;
    if (standbyIdentity(this.opts.dir, owner)) return;
    const standby = standbyOf(pem, owner);
    if (!standby) return;
    const adder = this.set.devices().find((c) => c.device === from.device) ?? from;
    this.keepStandby(standby, adder);
  }

  /** Update It for this device with the app (BLG-1433): it can, and how it goes now. */
  private appUpdateFrame(): Pick<MachineInfo, 'updatesApp' | 'appUpdate'> {
    if (!this.opts.appUpdate) return {};
    const now = this.opts.appUpdate.progress();
    return { updatesApp: true, ...(now ? { appUpdate: now } : {}) };
  }

  /** This install runs the app (a Mac or PC you sit at). */
  private screenHere(): boolean {
    return !this.opts.demo && (this.opts.screen ?? hasScreen)();
  }

  // ---- peers finding each other (BLG-1335)

  /** Let My Other Devices Run Work Here (BLG-1338): this device's own setting, on unless you turned it off. */
  othersRunHere(): boolean {
    return this.opts.settings?.current().othersRunHere !== false;
  }

  /** What a peer says of where it's dialed, on every sync (a computer or a plain app says nothing). */
  private reachFrame(): { reach?: DeviceReach } {
    if (!this.set.isPeer) return {};
    let address: string;
    try {
      address = this.opts.address();
    } catch {
      return {};
    }
    const relay = this.opts.relayUrl();
    return { reach: { address, relays: relay ? [relay] : [], device: this.set.self()!.device, ...(this.othersRunHere() ? {} : { closed: true as const }), ...(this.network?.holds() ? { holds: true as const } : {}) } };
  }

  /**
   * Where your network runs, as Always On keeps it (always-on.ts sets this, BLG-1337): a peer that
   * runs it says so on every sync, and one that hears it from another peer follows it there.
   */
  network?: { holds(): boolean; heard(holder: { id: string; name: string }): void };

  /** It may be you on the network while your Macs and PCs sleep (the synced standbyComputers, BLG-1440). */
  private standsIn(id: string): boolean {
    const list = this.opts.settings?.current().standbyComputers;
    return Array.isArray(list) && list.includes(id);
  }

  /** Peers that said they don't run your other devices' work now (BLG-1338). */
  private readonly closed = new Set<string>();

  /** Links that came in on the introduction key (their stand-in certificates). */
  private readonly intros = new WeakSet<DeviceCert>();
  private introKeys?: { readonly peerId: string; readonly pair: KeyPair; readonly hex: string; readonly cert: DeviceCert };

  /** Your identity's introduction key, while this install has your identity (held, or its standby copy). */
  private intro(): { readonly pair: KeyPair; readonly hex: string; readonly cert: DeviceCert } | undefined {
    const owner = this.set.owner();
    const you = this.set.holdsIdentity ? this.opts.identity : standbyIdentity(this.opts.dir, owner.peerId);
    if (!you) return undefined;
    if (this.introKeys?.peerId !== you.peerId) {
      const pair = introKeyPair(you) as KeyPair;
      const h = pair.publicKey.toString('hex');
      // What accept() is handed for such a link: nobody's certificate, only a marker.
      const cert: DeviceCert = { v: 1, owner: owner.peerId, ownerKey: owner.key, device: h, link: h, box: h, name: 'A new device of yours', platform: 'macos', role: 'app', issuedAt: 0, sig: '' };
      this.intros.add(cert);
      this.introKeys = { peerId: you.peerId, pair, hex: h, cert };
    }
    return this.introKeys;
  }

  private introCert(linkHex: string): DeviceCert | undefined {
    const intro = this.intro();
    return intro && intro.hex === linkHex ? intro.cert : undefined;
  }

  /**
   * A new device of yours introduced itself: the set it signed (your identity's), and which device it
   * is and where it's dialed. It's kept and answered; from now on it dials with its own key.
   */
  private introduced(socket: MessageSocket, frame: MachineSync | undefined): void {
    const device = frame?.reach?.device;
    if (!frame || !device) return socket.close(4001, 'Expected the device set');
    this.merged(this.set.merge(frame));
    const them = this.set.devices().find((c) => c.device === device && kindOf(c) === 'peer');
    if (!them) return socket.close(4010, 'That device isn’t one of yours');
    this.learn(them, frame.reach);
    this.book.update(deviceId(them), { lastSeen: Date.now() });
    socket.send(JSON.stringify({ ...this.set.syncFrame(), ...this.reachFrame() } satisfies MachineSync));
    socket.close(1000);
  }

  /** A peer of yours said where it's dialed: it's kept (or its address brought up to date), so it's listed and driven. */
  private learn(from: DeviceCert, reach: DeviceReach | undefined): void {
    if (!reach) return;
    const cert = this.set.devices().find((c) => c.device === from.device);
    if (!cert || kindOf(cert) !== 'peer' || cert.device === this.set.self()?.device) return;
    const id = deviceId(cert);
    if (reach.closed) this.closed.add(id);
    else this.closed.delete(id);
    if (reach.holds) this.network?.heard({ id, name: cert.name });
    const known = this.book.get(id);
    if (!known) {
      this.book.add({ cert, address: reach.address, relays: reach.relays, name: cert.name, pairedAt: Date.now(), lastSeen: Date.now() });
      this.opts.log?.(`machines: ${cert.name} is a device of yours with the app; listed`);
      return;
    }
    if (known.address !== reach.address || known.relays.join() !== reach.relays.join()) this.book.update(id, { address: reach.address, relays: reach.relays });
  }

  /** Where this install dials your other computers and peers, for `to`'s device (never to a phone, never `to` itself). */
  private othersFor(to: DeviceCert): Pick<MachineSync, 'others'> {
    if (roleOf(to) === 'phone' || !this.isApp()) return {};
    const others = this.book
      .all()
      .filter((r) => isDriven(r.cert) && this.set.holds(r.cert) && r.cert.device !== to.device)
      .slice(0, 32)
      .map((r) => ({ device: r.cert.device, address: r.address, relays: r.relays.slice(0, 4) }));
    return others.length ? { others } : {};
  }

  /**
   * Your devices another one of yours dials (BLG-1430): one of your set this install doesn't know an address
   * for yet is kept, so a device added from any Mac or PC of yours is listed on all of them. Known ones keep
   * the address they said themselves.
   */
  private learnOthers(from: DeviceCert, others: MachineSync['others']): void {
    if (!others?.length || !this.isApp() || !this.set.holds(from) || roleOf(from) === 'phone') return;
    const self = this.set.self()?.device;
    for (const o of others) {
      const cert = this.set.devices().find((c) => c.device === o.device);
      if (!cert || !isDriven(cert) || cert.device === self || this.book.get(deviceId(cert))) continue;
      this.book.add({ cert, address: o.address, relays: o.relays, name: cert.name, pairedAt: Date.now() });
      this.opts.log?.(`machines: ${cert.name} is a device of yours ${from.name} knows; listed`);
    }
  }

  /** A device was signed again (an app became a peer): the book keeps its newest certificate. */
  private followCerts(): void {
    for (const r of this.book.all()) {
      const cert = this.set.devices().find((c) => c.device === r.cert.device && c.issuedAt > r.cert.issuedAt);
      if (cert) this.book.add({ ...r, cert });
    }
  }

  // ---- your settings on every device (BLG-805)

  /** Your settings as this install tells `cert`'s device (with your secrets only where they sync). */
  private settingsFor(cert: DeviceCert): Pick<MachineSync, 'settings'> {
    const sync = this.opts.settings;
    if (!sync || roleOf(cert) === 'phone') return {};
    return { settings: sync.frame({ id: deviceId(cert) }, this.set.holdsIdentity) };
  }

  private takeSettings(cert: DeviceCert, frame: MachineSync): void {
    if (frame.settings === undefined || roleOf(cert) === 'phone') return;
    this.opts.settings?.merge({ id: deviceId(cert), name: cert.name, role: roleOf(cert) }, frame.settings, this.set.holdsIdentity);
  }

  /** Your Devices Keep the Same .env Files and Variables (BLG-1418): on unless you turned it off (synced). */
  keepsSameEnv(): boolean {
    return this.opts.settings?.current().sameEnvOnDevices !== false;
  }

  /**
   * Whether `cert`'s device keeps the same .env files and variables as this one, with no ask: both are
   * devices of yours with the app (an app or a peer, never a headless computer or a phone), and it's on.
   */
  sameEnvWith(cert: DeviceCert): boolean {
    const kind = kindOf(cert);
    return this.keepsSameEnv() && this.isApp() && (kind === 'app' || kind === 'peer') && this.set.holds(cert) && cert.device !== this.set.self()?.device;
  }

  /** Your env files as this install tells `cert`'s device (only one with the app). */
  private async envFor(cert: DeviceCert): Promise<Pick<MachineSync, 'envFiles'>> {
    const env = this.opts.envSync;
    if (!env || !this.sameEnvWith(cert)) return {};
    const frame = await env.frame({ id: deviceId(cert) }).catch((err: unknown) => void this.opts.log?.(`env-sync: couldn't look at your env files: ${err instanceof Error ? err.message : String(err)}`));
    return frame ? { envFiles: frame } : {};
  }

  private async takeEnv(cert: DeviceCert, frame: MachineSync): Promise<void> {
    const env = this.opts.envSync;
    if (!env || frame.envFiles === undefined || !this.sameEnvWith(cert)) return;
    await env.merge({ id: deviceId(cert), name: cert.name }, frame.envFiles).catch((err: unknown) => void this.opts.log?.(`env-sync: couldn't take env files from ${cert.name}: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** Keep My Secrets in Sync With a computer (the one ask for it, in Settings), or stop; it hears at once. */
  keepSecrets(id: string, on: boolean): MachineView {
    const r = this.book.get(id);
    if (!r || !this.drives(r)) throw new Error('That computer isn’t one of yours here');
    if (!this.opts.settings) throw new Error('Settings don’t sync on this Beluga');
    this.opts.settings.setSecretsWith(id, on);
    this.syncAll();
    return this.view(r);
  }

  /** How your settings sync: how many, and the conflicts to say. */
  settingsSync(): SettingsSyncView {
    return this.opts.settings?.view() ?? { synced: 0, conflicts: [] };
  }

  clearSettingsConflicts(): void {
    this.opts.settings?.clearConflicts();
  }

  private view(r: MachineRecord): MachineView {
    const live = this.live.get(deviceId(r.cert));
    // Online while its last answer is recent; an ask that failed says offline at once.
    const grace = (this.opts.pollMs ?? POLL_MS) * ONLINE_GRACE;
    const fresh = live?.ok && Date.now() - live.at < grace;
    // Just added and never answered an ask yet (its first one can be slow): still being looked for, never offline (BLG-1409).
    const justAdded = !live?.info && Date.now() - r.pairedAt < Math.max(grace, JUST_ADDED_MS);
    const status = !live ? 'unknown' : fresh ? 'online' : justAdded ? 'unknown' : 'offline';
    const skew = skewOf(IPC_VERSION, live?.info?.ipc);
    // A device with the app whose app updates from here (BLG-1433) has Update It like a server.
    const words = skewWords(r.name, live?.info?.version ?? r.version, skew, kindOf(r.cert) === 'peer' && !live?.info?.updatesApp);
    return {
      id: deviceId(r.cert),
      name: live?.info?.name ?? r.name,
      ...((live?.info?.icon ?? r.icon) ? { icon: (live?.info?.icon ?? r.icon) as MachineIcon } : {}),
      platform: r.cert.platform,
      ...(kindOf(r.cert) === 'peer' ? { peer: true as const } : {}),
      ...(this.closed.has(deviceId(r.cert)) ? { closed: true as const } : {}),
      ...(r.version ? { version: r.version } : {}),
      pairedAt: r.pairedAt,
      ...(r.lastSeen !== undefined ? { lastSeen: r.lastSeen } : {}),
      status,
      ...(status === 'online' && live?.rttMs !== undefined ? { rttMs: live.rttMs } : {}),
      ...(live?.info ? { info: live.info } : {}),
      ...(live?.info?.kind ? { kind: live.info.kind } : {}),
      ...(live?.info?.region ? { region: live.info.region } : {}),
      ...(live?.info?.distro ? { distro: live.info.distro, ...(live.info.distroVersion ? { distroVersion: live.info.distroVersion } : {}) } : {}),
      skew,
      ...(words ? { readOnly: true, note: words.text, update: words.update } : {}),
      ...(this.opts.settings?.secretsOn(deviceId(r.cert)) ? { secrets: true } : {}),
      ...(r.ssh ? { ssh: r.ssh } : {}),
      ...(this.opts.alwaysOn?.at() === deviceId(r.cert) ? { alwaysOn: true } : {}),
      ...(this.standsIn(deviceId(r.cert)) ? { standsIn: true as const } : {}),
    };
  }
}

const parseSync = (text: string): MachineSync | undefined => {
  try {
    const parsed = MachineSync.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Send one frame and wait for the one answer (or the close). */
function exchange(socket: MessageSocket, frame: string): Promise<MachineSync | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => (socket.terminate(), resolve(undefined)), SYNC_TIMEOUT_MS);
    socket.once('message', (text) => {
      clearTimeout(timer);
      resolve(parseSync(text));
      socket.close(1000);
    });
    socket.once('close', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    socket.send(frame);
  });
}
