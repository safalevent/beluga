import { randomBytes } from 'node:crypto';
import { parkIdentity } from './identity-park.js';
import path from 'node:path';
import { kindOf, roleOf } from '../companion/device-crypto.js';
import { deviceId } from '../companion/devices.js';
import type { DeviceCert } from '../companion/protocol.js';
import type { SwappableIdentity } from '../core/identity.js';
import { type Identity, identityFromPem, identityPem, saveIdentity } from '../net/crypto.js';
import { STANDBY_IDENTITY, identityOrOneOff, readIdentityFile, standbyIdentity } from './identity-load.js';
import { StandInChanges, applyChanges, changesSince, endStandIn } from './standin-settings.js';
import { rmSync } from 'node:fs';
import type { MessageSocket } from '../net/transport.js';
import type { Settings } from '../shared/settings-schema.js';
import { type AoEnd, type AoFrame, IDENTITY_FILE, STANDBY, Staging, carriedFrom, dropReplicas, dropStaged, installReplica, installStaged, keepOnlyReplica, latestReplica, networkFiles, parseAo, sendParts, stagedEnd, wipeNetwork } from './always-on-bundle.js';
import { readAlwaysOn, whereabouts, writeAlwaysOn } from './always-on-state.js';
import type { MachineRecord } from './book.js';
import type { Machines } from './machines.js';
import { type LeaseHandle, RENEW_MS, REPLICA_MS, TAKEOVER_MS } from './lease.js';

/**
 * Make Always On (BLG-796): one computer of yours becomes you on the network. Your identity,
 * friends network and the settings that are you to friends move there over your own end-to-end
 * device link, after one confirmation in Settings › Your Computers; the install that gave them stops
 * running the network, keeps a stand-in key of its own, and shows the network through the link.
 * Make This Mac Always On brings it back the same way; another computer goes through this one.
 *
 * Never two of you, never none, along the way. The handover has two steps:
 *  1. The giver stops its network and sends everything (always-on-bundle.ts). The taker stages it,
 *     checks every file and that the identity is the one its device set belongs to, says ready.
 *  2. The giver notes where you are now, lets go of the identity (its files wiped) and says commit;
 *     the taker installs what it staged, becomes you and starts the network.
 * A link that drops before step 2 changes nothing: the giver starts its network again. One that drops
 * after it leaves the staging on the taker, and the commit is said again until it lands.
 *
 * Every device certificate stays valid (the same identity signed it), and each install keeps its own
 * companion address (pinned before the identity changes), so phones and computers reach it as before.
 *
 * With several Macs or PCs of yours that have the app (peers, BLG-1337), the same runs between them
 * by itself. Each peer takes part in the lease and keeps a standby copy and a replica. The one that
 * runs your network says so on every sync, and the others follow it. When it quits cleanly it hands
 * your network to the peer it heard last (`release`); when it vanishes, a peer takes over after the
 * usual wait, one at a time, and keeps it: a peer that comes back finds the lease and is a mirror.
 *
 * Nobody picks an Always On any more (BLG-1440). A computer without the app you allowed (Settings
 * asks when it's added: the synced standbyComputers) is fed your identity and a replica by whichever
 * device is you (`whileHolding`), and its own lease keeper makes it you once every device of yours with
 * the app is asleep. An app of yours that's awake takes you back from it at once (`reclaim`), and the
 * computer keeps its standby copy for the next time. Every takeover is for good: nothing hands back.
 */

const STEP_MS = 120_000;
const RETRY_MS = 60_000;
/** A computer that didn't give you back (or wasn't fed) is asked again after this long. */
const RECLAIM_RETRY_MS = 60_000;
/** On quit, a computer allowed to stand in takes you only if it answered this lately. */
const LATELY_MS = 2 * 60_000;
/** This Mac's own copy of your identity once it made a computer your Always On (BLG-799): to stand in while that one is down for long, and for rooms here (BLG-846). It never leaves this Mac. */
export { STANDBY_IDENTITY };

export interface AlwaysOnView {
  /** This install is you on the network. */
  readonly here: boolean;
  /** Where you are otherwise: the device's id and name. */
  readonly id?: string;
  readonly name?: string;
  readonly since?: number;
  /** A handover is under way: what it does now. */
  readonly busy?: string;
  /** A handover whose last step hasn't been heard back yet (it's asked again by itself). */
  readonly pending?: boolean;
  /** This install stands in for your Always On while it's down (BLG-799): it hands back once it answers. */
  readonly standIn?: { readonly id: string; readonly name: string; readonly since?: number };
}

/** This daemon's friends network, as a handover turns it off and on (core/network.ts NetworkSwitch). */
export interface AlwaysOnNetwork {
  set(on: boolean): Promise<void>;
  rename(name: string): void;
}

export interface AlwaysOnOptions {
  /** ~/.beluga. */
  readonly dir: string;
  readonly machines: Machines;
  readonly you: SwappableIdentity;
  readonly network: () => AlwaysOnNetwork | undefined;
  readonly settings: { load(): Settings; save(patch: Partial<Settings>): void };
  /** Keep this install's companion address as it is now, whoever it becomes (companion/host.ts). */
  readonly pinAddress: (current: SwappableIdentity['identity']) => void;
  /** The phones paired on this install (their device keys). */
  readonly phones: () => readonly string[];
  /** The network was handed over: the view this install shows changed. */
  readonly onChange?: () => void;
  /** Settings that are you to friends were just written here (taking your network, or standing in): the running parts read them again (BLG-848). */
  readonly settingsChanged?: () => void;
  /** The demo: its computers (demo.ts), with the Mac mini as your Always On. */
  readonly demo?: { readonly start: { id: string; name: string }; readonly name: (id: string) => string | undefined };
  readonly stepMs?: number;
  readonly retryMs?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

/** Frames off a link as they come; `next` waits for one (undefined: closed or too slow). */
function reader(socket: MessageSocket): { next(ms: number): Promise<AoFrame | undefined> } {
  const queue: AoFrame[] = [];
  const waiting: Array<(f: AoFrame | undefined) => void> = [];
  let closed = false;
  socket.on('message', (text) => {
    const frame = parseAo(text) ?? { t: 'ao-no' as const, reason: 'That answer made no sense' };
    const w = waiting.shift();
    if (w) w(frame);
    else queue.push(frame);
  });
  socket.once('close', () => {
    closed = true;
    for (const w of waiting.splice(0)) w(undefined);
  });
  return {
    next: (ms) => {
      const queued = queue.shift();
      if (queued || closed) return Promise.resolve(queued);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const i = waiting.indexOf(done);
          if (i >= 0) waiting.splice(i, 1);
          resolve(undefined);
        }, ms);
        timer.unref?.();
        const done = (f: AoFrame | undefined): void => {
          clearTimeout(timer);
          resolve(f);
        };
        waiting.push(done);
      });
    },
  };
}

const send = (socket: MessageSocket, frame: AoFrame): void => {
  if (socket.isOpen) socket.send(JSON.stringify(frame));
};
const newStage = (): string => randomBytes(16).toString('hex');
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class AlwaysOn {
  private busy?: string;
  private turn: Promise<unknown> = Promise.resolve();
  private retry?: NodeJS.Timeout;
  private demoAt?: { id: string; name: string } | undefined;
  private stopped = false;

  private keeper?: LeaseHandle;
  /** When each computer allowed to stand in was last fed (this install's clock). */
  private readonly fed = new Map<string, number>();
  private reclaimTried = Number.NEGATIVE_INFINITY;

  constructor(private readonly opts: AlwaysOnOptions) {
    this.demoAt = opts.demo?.start;
    // Where your network runs, said and heard on every sync between peers (BLG-1337).
    if (!opts.demo) opts.machines.network = { holds: () => this.holding(), heard: (holder) => this.follow(holder) };
  }

  /** A handover this install gave and hasn't heard the end of: say commit again (now, and every minute until it lands). */
  start(): void {
    if (readAlwaysOn(this.opts.dir)?.pending) void this.finishPending();
    // Your Always On from before BLG-1440 keeps working: it becomes a computer that is you while your devices sleep.
    const at = this.at();
    if (!this.opts.demo && at && this.isApp() && this.isComputer(at) && !this.standbys().includes(at)) {
      this.opts.settings.save({ standbyComputers: [...this.standbys(), at] });
      this.opts.log?.(`always-on: your Always On (${at}) is now you on the network while your devices sleep`);
    }
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
  }

  /** The device that is you on the network, if it isn't this install. */
  at(): string | undefined {
    if (this.opts.demo) return this.demoAt?.id;
    const w = whereabouts(this.opts.dir);
    return w.here ? undefined : w.id;
  }

  view(): AlwaysOnView {
    const busy = this.busy ? { busy: this.busy } : {};
    if (this.opts.demo) return this.demoAt ? { here: false, ...this.demoAt, ...busy } : { here: true, ...busy };
    const w = whereabouts(this.opts.dir);
    const pending = readAlwaysOn(this.opts.dir)?.pending ? { pending: true } : {};
    return w.here ? { here: true, ...(w.since ? { since: w.since } : {}), ...(w.standIn ? { standIn: { ...w.standIn, ...(w.since ? { since: w.since } : {}) } } : {}), ...busy } : { here: false, id: w.id, name: w.name, since: w.since, ...busy, ...pending };
  }

  /**
   * Make Always On: `target` ('here', or one of your computers by id) becomes you on the network.
   * Asked once (Settings said what moves); one handover at a time.
   */
  make(target: string): Promise<AlwaysOnView> {
    const next = this.turn.then(() => this.move(target));
    this.turn = next.catch(() => undefined);
    return next;
  }

  private async move(target: string): Promise<AlwaysOnView> {
    if (this.opts.demo) return this.demoMove(target);
    const { machines } = this.opts;
    const from = this.at();
    if ((target === 'here' && from === undefined) || target === from) return this.view();
    const record = (id: string): MachineRecord => {
      const r = machines.book.get(id);
      if (!r || !machines.drives(r)) throw new Error('That computer isn’t one of yours here');
      return r;
    };
    // Checked before anything moves: a computer that isn't yours stops it here.
    const to = target === 'here' ? undefined : record(target);
    if (from === undefined && !machines.set.holdsIdentity) throw new Error('This Beluga doesn’t hold your identity, so it can’t hand it on');
    try {
      // From another computer: back here first (not started when it goes on at once).
      if (from !== undefined) await this.bringBack(record(from), { start: to === undefined, standby: this.standbys().includes(from) });
      if (to) await this.handTo(to);
    } finally {
      this.busy = undefined;
      this.opts.onChange?.();
    }
    // Your network as your Always On has it, shown here now rather than at the next poll.
    if (to) void machines.poll().catch(() => undefined);
    return this.view();
  }

  private demoMove(target: string): AlwaysOnView {
    const name = target === 'here' ? undefined : this.opts.demo?.name(target);
    if (target !== 'here' && !name) throw new Error('That computer isn’t one of yours here');
    this.demoAt = name ? { id: target, name } : undefined;
    this.opts.onChange?.();
    return this.view();
  }

  // ---- this install gives

  /** Hand your identity and network to computer `r` (this install holds them); `merge`: a stand-in handing back (BLG-799). */
  private async handTo(r: MachineRecord, how: { merge?: boolean } = {}): Promise<void> {
    const { machines, dir, you } = this.opts;
    const id = deviceId(r.cert);
    const stage = newStage();
    this.busy = how.merge ? `Handing you back to ${r.name}…` : `Moving you to ${r.name}…`;
    this.opts.onChange?.();
    const socket = await machines.openLink(r);
    const rd = reader(socket);
    const sw = this.opts.network();
    try {
      send(socket, { t: 'always-on', op: 'take', stage, from: machines.hereName().slice(0, 64), ...(how.merge ? { merge: true } : {}) });
      // Off before the first byte leaves: nothing arrives here that the copy wouldn't have.
      await sw?.set(false);
      this.sendBundle(socket, stage, { merge: how.merge === true });
      const ready = await rd.next(this.opts.stepMs ?? STEP_MS);
      if (ready?.t !== 'ao-ready' || ready.stage !== stage) throw new Error(ready?.t === 'ao-no' ? ready.reason : `${r.name} didn’t take it: nothing moved.`);
    } catch (err) {
      socket.close(1000);
      await this.restartNetwork();
      throw err;
    }
    // The lease names the taker before this one lets go: it never finds this one's lease and stands down (BLG-1337).
    await this.keeper?.handOver({ id, name: r.name }).catch((err: unknown) => this.opts.log?.(`always-on: couldn't name ${r.name} in the lease: ${words(err)}`));
    // This Mac keeps its own copy, to stand in with while the Always On is down for long (BLG-799).
    saveIdentity(path.join(dir, STANDBY_IDENTITY), you.current());
    this.letGo({ id, name: r.name }, stage);
    endStandIn(dir);
    send(socket, { t: 'ao-commit', stage });
    const done = await rd.next(this.opts.stepMs ?? STEP_MS);
    socket.close(1000);
    if (done?.t === 'ao-done') this.settled();
    else this.later();
    this.opts.log?.(`always-on: you are on ${r.name} now`);
  }

  /** Everything that moves, on the link: the files, then the end with your identity (a replica's leaves it out). */
  private sendBundle(socket: MessageSocket, stage: string, how: { replica?: boolean; merge?: boolean; identity?: boolean } = {}): void {
    const { dir, machines, you } = this.opts;
    const files = sendParts(dir, (part) => send(socket, part));
    const carried = carriedFrom(this.opts.settings.load());
    // Handing back, only what changed while this one stood in: the Always On keeps the rest as it has it (BLG-848).
    const settings = how.merge ? { settings: {}, changes: changesSince(dir, carried, this.now()) } : { settings: carried };
    const end: AoEnd = { t: 'ao-end', stage, identity: how.replica && !how.identity ? '' : identityPem(you.current()), owner: you.current().peerId, files, ...settings, devset: machines.set.syncFrame(), ...(how.replica ? { replica: true } : {}) };
    send(socket, end);
  }

  /** The point of no return on the giving side: where you are is noted, the identity and network files go, a stand-in key stays. */
  private letGo(at: { id: string; name: string }, stage: string | undefined): void {
    const { dir, machines, you } = this.opts;
    writeAlwaysOn(dir, { v: 1, at, since: this.now(), ...(stage ? { pending: { id: at.id, stage } } : {}) });
    machines.set.release(this.opts.phones());
    this.opts.pinAddress(you.identity);
    // identity.json holding a stand-in key (this Mac standing in) stays: it's what this Mac goes back to.
    const onDisk = readIdentityFile(path.join(dir, IDENTITY_FILE));
    wipeNetwork(dir, { keepIdentity: onDisk !== undefined && onDisk.peerId !== you.current().peerId });
    // A stand-in key kept there but broken mustn't stop the handover halfway: a one-off, as at start.
    you.swap(identityOrOneOff(path.join(dir, IDENTITY_FILE), (m) => this.opts.log?.(`always-on: ${m}`)));
  }

  private settled(): void {
    const state = readAlwaysOn(this.opts.dir);
    if (state?.pending) writeAlwaysOn(this.opts.dir, { v: 1, at: state.at, since: state.since });
    clearTimeout(this.retry);
  }

  private later(): void {
    if (this.stopped) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.finishPending(), this.opts.retryMs ?? RETRY_MS);
    this.retry.unref?.();
  }

  /** Say commit again for a handover whose last step wasn't heard back. */
  async finishPending(): Promise<boolean> {
    const pending = readAlwaysOn(this.opts.dir)?.pending;
    if (!pending || this.stopped) return true;
    const r = this.opts.machines.book.get(pending.id);
    if (!r) return true;
    try {
      const socket = await this.opts.machines.openLink(r);
      const rd = reader(socket);
      send(socket, { t: 'always-on', op: 'commit', stage: pending.stage });
      const done = await rd.next(this.opts.stepMs ?? STEP_MS);
      socket.close(1000);
      if (done?.t === 'ao-done') {
        this.settled();
        this.opts.onChange?.();
        return true;
      }
    } catch (err) {
      this.opts.log?.(`always-on: couldn't reach ${r.name} to finish moving you: ${words(err)}`);
    }
    this.later();
    return false;
  }

  /** The network back on as it was (a handover that didn't happen). */
  private async restartNetwork(): Promise<void> {
    const on = this.opts.settings.load().network === true;
    await this.opts.network()?.set(on).catch((err: unknown) => this.opts.log?.(`always-on: the network didn't start again: ${words(err)}`));
  }

  // ---- this install takes

  /** Take your identity back from computer `r`: it gives, this install becomes you. */
  private async bringBack(r: MachineRecord, how: { start: boolean; standby?: boolean }): Promise<void> {
    const { machines } = this.opts;
    const stage = newStage();
    this.busy = `Moving you back from ${r.name}…`;
    this.opts.onChange?.();
    const socket = await machines.openLink(r);
    const rd = reader(socket);
    send(socket, { t: 'always-on', op: 'give', stage, ...(how.standby ? { standby: true } : {}) });
    const staged = await this.receive(socket, rd, stage);
    if (staged) {
      send(socket, { t: 'ao-no', reason: staged });
      socket.close(1000);
      throw new Error(staged);
    }
    send(socket, { t: 'ao-ready', stage, peerId: machines.set.owner().peerId });
    const commit = await rd.next(this.opts.stepMs ?? STEP_MS);
    // The commit lost on the way: what it says now decides (it let go, or it kept it).
    const gave = commit?.t === 'ao-commit' && commit.stage === stage ? true : await this.letGoThere(r);
    if (!gave) {
      socket.close(1000);
      dropStaged(this.opts.dir);
      throw new Error(`${r.name} kept your network: nothing moved.`);
    }
    await this.install(stage, { start: how.start });
    send(socket, { t: 'ao-done', peerId: machines.set.owner().peerId });
    socket.close(1000);
    this.opts.log?.(`always-on: you are on ${machines.hereName()} again`);
  }

  /** Whether `r` let go of your identity (asked over a fresh link). */
  private async letGoThere(r: MachineRecord): Promise<boolean> {
    try {
      const socket = await this.opts.machines.openLink(r);
      const rd = reader(socket);
      send(socket, { t: 'always-on', op: 'status' });
      const status = await rd.next(this.opts.stepMs ?? STEP_MS);
      socket.close(1000);
      return status?.t === 'ao-status' && !status.here;
    } catch {
      return false;
    }
  }

  /** Stage a bundle off the link and check it; returns why not, or undefined when it's whole and yours. */
  private async receive(socket: MessageSocket, rd: ReturnType<typeof reader>, stage: string, folder?: string): Promise<string | undefined> {
    const staging = new Staging(this.opts.dir, stage, folder);
    const fail = (why: string): string => {
      if (folder) rmSync(path.join(this.opts.dir, folder, stage), { recursive: true, force: true });
      else dropStaged(this.opts.dir);
      return why;
    };
    for (;;) {
      const f = await rd.next(this.opts.stepMs ?? STEP_MS);
      if (!f) return fail('The link dropped before everything arrived: nothing moved.');
      if (f.t === 'ao-no') return fail(f.reason);
      if (f.t === 'ao-end') {
        const why = staging.finish(f) ?? (folder ? this.ownersReplica(f) : this.yours(f));
        return why ? fail(why) : undefined;
      }
      if (f.t !== 'ao-part') return fail('That handover went wrong: nothing moved.');
      staging.part(f);
    }
  }

  /** A replica is of your own network: the same owner as this install's set. */
  private ownersReplica(end: AoEnd): string | undefined {
    return end.replica && end.owner === this.opts.machines.set.owner().peerId ? undefined : 'That replica isn’t of your network';
  }

  /** The identity that came is the one this install's device set belongs to (nobody else's). */
  private yours(end: AoEnd): string | undefined {
    try {
      const identity = identityFromPem(end.identity);
      const owner = this.opts.machines.set.owner().peerId;
      if (identity.peerId !== end.owner || identity.peerId !== owner) return 'That identity isn’t the one this computer belongs to: nothing moved.';
      return undefined;
    } catch {
      return 'That identity didn’t read: nothing moved.';
    }
  }

  /** Become you: the staged network in place, your identity kept and taken, the network started (unless it goes on at once). */
  private async install(stage: string, how: { start: boolean; merge?: boolean }): Promise<void> {
    const { dir, machines, you } = this.opts;
    const end = stagedEnd(dir, stage);
    if (!end) throw new Error('Nothing is staged for that handover');
    const identity = identityFromPem(end.identity);
    // This computer's own identity, with its friends, is kept before yours takes its place (BLG-1477).
    parkIdentity(dir, identity.peerId);
    this.opts.pinAddress(you.identity);
    machines.set.takeOver(end.devset, this.opts.phones());
    saveIdentity(path.join(dir, IDENTITY_FILE), identity);
    installStaged(dir, stage, { merge: how.merge === true });
    const changes = how.merge ? StandInChanges.safeParse(end.changes) : undefined;
    this.opts.settings.save({ ...(how.merge ? (changes?.success ? applyChanges(this.opts.settings.load(), changes.data) : {}) : end.settings), network: true });
    this.opts.settingsChanged?.();
    writeAlwaysOn(dir, { v: 1, at: 'here', since: this.now() });
    // You're here now: a standby copy and replicas have nothing left to stand in for.
    rmSync(path.join(dir, STANDBY_IDENTITY), { force: true });
    dropReplicas(dir);
    you.swap(identity);
    const sw = this.opts.network();
    if (!sw) return;
    const name = end.settings.displayName ?? end.settings.name;
    if (name) sw.rename(name);
    if (how.start) await sw.set(true).catch((err: unknown) => this.opts.log?.(`always-on: the network didn't start here: ${words(err)}`));
    // The lease names this install at once, so your other devices follow it here.
    void this.keeper?.tick().catch(() => undefined);
  }

  // ---- an app of yours asks this computer (Machines.accept routes the link here)

  serve(socket: MessageSocket, cert: DeviceCert, helloText: string): void {
    const hello = parseAo(helloText);
    const rd = reader(socket);
    if (hello?.t !== 'always-on' || roleOf(cert) !== 'app') return socket.close(4001, 'Only an app of yours moves your network');
    const answer = (): Promise<void> => {
      switch (hello.op) {
        case 'status':
          send(socket, { t: 'ao-status', here: this.at() === undefined && this.opts.machines.set.holdsIdentity, ...(hello.stage ? { staged: stagedEnd(this.opts.dir, hello.stage) !== undefined } : {}) });
          socket.close(1000);
          return Promise.resolve();
        case 'take':
          return this.take(socket, rd, hello.stage, hello.merge === true);
        case 'replica':
          return this.sendReplica(socket, rd, hello.stage);
        case 'commit':
          return this.commitLater(socket, hello.stage);
        case 'give':
          return this.give(socket, rd, cert, hello.stage, hello.standby === true);
        case 'standby':
          return this.keepStandby(socket, rd, cert, hello.stage);
        case 'forget':
          return this.forgetStandby(socket);
      }
    };
    const run = this.turn.then(answer);
    this.turn = run.catch((err: unknown) => {
      this.opts.log?.(`always-on: ${words(err)}`);
      send(socket, { t: 'ao-no', reason: words(err) });
      socket.close(1000);
    });
  }

  /** An app of yours hands your network to this computer. */
  private async take(socket: MessageSocket, rd: ReturnType<typeof reader>, stage: string | undefined, merge: boolean): Promise<void> {
    if (!stage) return void socket.close(4001, 'No handover named');
    if (this.holding() && !merge) {
      send(socket, { t: 'ao-no', reason: `${this.opts.machines.hereName()} already is you on the network.` });
      return void socket.close(1000);
    }
    this.busy = 'Taking your network…';
    try {
      // Your app stood in while this one was away, and is newer: never two of you, so this one's network stops first (BLG-799).
      if (merge) await this.opts.network()?.set(false);
      const why = await this.receive(socket, rd, stage);
      if (why) {
        send(socket, { t: 'ao-no', reason: why });
        return void socket.close(1000);
      }
      send(socket, { t: 'ao-ready', stage, peerId: this.opts.machines.set.owner().peerId });
      const commit = await rd.next(this.opts.stepMs ?? STEP_MS);
      // No commit on this link: the staging waits for one said again.
      if (commit?.t !== 'ao-commit' || commit.stage !== stage) {
        socket.close(1000);
        if (merge) await this.restartNetwork();
        return;
      }
      await this.install(stage, { start: true, merge });
      send(socket, { t: 'ao-done', peerId: this.opts.machines.set.owner().peerId });
      socket.close(1000);
      this.opts.log?.('always-on: this computer is you on the network now');
    } finally {
      this.busy = undefined;
      this.opts.onChange?.();
    }
  }

  /** A commit said again: install what's staged, or say done when it already was. */
  private async commitLater(socket: MessageSocket, stage: string | undefined): Promise<void> {
    if (stage && stagedEnd(this.opts.dir, stage)) await this.install(stage, { start: true });
    const holds = this.opts.machines.set.holdsIdentity && this.at() === undefined;
    send(socket, holds ? { t: 'ao-done', peerId: this.opts.machines.set.owner().peerId } : { t: 'ao-no', reason: 'Nothing is staged for that handover' });
    socket.close(1000);
    this.opts.onChange?.();
  }

  /** An app of yours takes your network back from this computer. */
  private async give(socket: MessageSocket, rd: ReturnType<typeof reader>, cert: DeviceCert, stage: string | undefined, standby = false): Promise<void> {
    const { machines, dir, you } = this.opts;
    if (!stage) return void socket.close(4001, 'No handover named');
    if (!machines.set.holdsIdentity || this.at() !== undefined) {
      send(socket, { t: 'ao-no', reason: `${machines.hereName()} isn’t you on the network.` });
      return void socket.close(1000);
    }
    this.busy = `Moving you to ${cert.name}…`;
    try {
      await this.opts.network()?.set(false);
      this.sendBundle(socket, stage);
      const ready = await rd.next(this.opts.stepMs ?? STEP_MS);
      if (ready?.t !== 'ao-ready' || ready.stage !== stage) {
        socket.close(1000);
        return void (await this.restartNetwork());
      }
      // The lease names the taker before this one lets go: it never finds this one's lease and stops.
      await this.keeper?.handOver({ id: deviceId(cert), name: cert.name }).catch((err: unknown) => this.opts.log?.(`always-on: couldn't name ${cert.name} in the lease: ${words(err)}`));
      // Allowed to stand in: this computer keeps its own copy, to be you again the next time your devices sleep (BLG-1440).
      if (standby) saveIdentity(path.join(dir, STANDBY_IDENTITY), you.current());
      this.letGo({ id: deviceId(cert), name: cert.name }, undefined);
      send(socket, { t: 'ao-commit', stage });
      await rd.next(this.opts.stepMs ?? STEP_MS);
      socket.close(1000);
      this.opts.log?.(`always-on: you are on ${cert.name} now`);
    } finally {
      this.busy = undefined;
      this.opts.onChange?.();
    }
  }

  // ---- never two of you, never none (BLG-799, lease.ts decides when)

  /** This install has taken part in an Always On (it keeps where you are in always-on.json), or is a peer of yours (BLG-1337). */
  involved(): boolean {
    return readAlwaysOn(this.opts.dir) !== undefined || this.opts.machines.set.isPeer || (this.isApp() && this.standbys().length > 0);
  }

  // ---- computers without the app that are you while your devices sleep (BLG-1440)

  /** The computers allowed to stand in (synced: every device of yours agrees). */
  standbys(): readonly string[] {
    return this.opts.settings.load().standbyComputers ?? [];
  }

  /** This install is an app of yours (a Mac or PC with the app), not a computer you only drive. */
  private isApp(): boolean {
    const self = this.opts.machines.set.self();
    return self !== undefined && roleOf(self) === 'app';
  }

  /** `id` is a computer of yours without the app. */
  private isComputer(id: string): boolean {
    const cert = this.opts.machines.set.devices().find((c) => deviceId(c) === id) ?? this.opts.machines.book.get(id)?.cert;
    return cert !== undefined && kindOf(cert) === 'computer';
  }

  /** Let computer `id` be you on the network while your Macs and PCs sleep, or no longer. Asked once, when it's added. */
  async allowStandIn(id: string, allow: boolean): Promise<AlwaysOnView> {
    const r = this.opts.machines.book.get(id);
    if (!r || !this.opts.machines.drives(r) || kindOf(r.cert) !== 'computer') throw new Error('Only a computer of yours without the app can be you while your devices sleep');
    const others = this.standbys().filter((x) => x !== id);
    this.opts.settings.save({ standbyComputers: allow ? [...others, id] : others });
    this.fed.delete(id);
    if (allow) void this.keeper?.tick().catch(() => undefined);
    else if (!this.opts.demo) void this.forget(r).catch((err: unknown) => this.opts.log?.(`always-on: ${r.name} didn't drop its standby copy yet: ${words(err)}`));
    this.opts.onChange?.();
    return this.view();
  }

  /** While this install is you: each computer allowed to stand in gets your identity and a fresh replica, every few minutes. */
  whileHolding(): Promise<void> {
    if (this.opts.demo || this.busy) return Promise.resolve();
    const now = this.now();
    const feeds: Promise<void>[] = [];
    for (const id of this.standbys()) {
      const r = this.opts.machines.book.get(id);
      if (!r || !this.opts.machines.drives(r) || kindOf(r.cert) !== 'computer' || now - (this.fed.get(id) ?? Number.NEGATIVE_INFINITY) < REPLICA_MS) continue;
      this.fed.set(id, now);
      feeds.push(
        this.feed(r).catch((err: unknown) => {
          // Asked again in a minute, not in ten.
          this.fed.set(id, now - REPLICA_MS + RETRY_MS);
          this.opts.log?.(`always-on: couldn't give ${r.name} a standby copy: ${words(err)}`);
        }),
      );
    }
    // The lease round never waits on a slow computer; a test may.
    return Promise.all(feeds).then(() => undefined);
  }

  private feed(r: MachineRecord): Promise<void> {
    const next = this.turn.then(async () => {
      if (!this.holding()) return;
      const stage = newStage();
      const socket = await this.opts.machines.openLink(r);
      const rd = reader(socket);
      send(socket, { t: 'always-on', op: 'standby', stage });
      this.sendBundle(socket, stage, { replica: true, identity: true });
      const done = await rd.next(this.opts.stepMs ?? STEP_MS);
      socket.close(1000);
      if (done?.t !== 'ao-done') throw new Error(done?.t === 'ao-no' ? done.reason : `${r.name} didn’t keep it`);
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** Tell computer `r` it may no longer stand in: it drops its standby copy and replica. */
  private async forget(r: MachineRecord): Promise<void> {
    const socket = await this.opts.machines.openLink(r);
    const rd = reader(socket);
    send(socket, { t: 'always-on', op: 'forget' });
    await rd.next(this.opts.stepMs ?? STEP_MS);
    socket.close(1000);
  }

  /** On a computer allowed to stand in: your app gives it your identity and a replica, to be you while your devices sleep. */
  private async keepStandby(socket: MessageSocket, rd: ReturnType<typeof reader>, cert: DeviceCert, stage: string | undefined): Promise<void> {
    const { dir, machines } = this.opts;
    if (!stage || this.holding() || this.isApp()) {
      send(socket, { t: 'ao-no', reason: this.holding() ? `${machines.hereName()} is you on the network now.` : 'Only a computer without the app keeps a standby copy' });
      return void socket.close(1000);
    }
    const why = await this.receive(socket, rd, stage, STANDBY);
    const end = why ? undefined : stagedEnd(dir, stage, STANDBY);
    let identity: Identity | undefined;
    try {
      identity = end ? identityFromPem(end.identity) : undefined;
    } catch {
      identity = undefined;
    }
    if (!identity || identity.peerId !== machines.set.owner().peerId) {
      rmSync(path.join(dir, STANDBY, stage), { recursive: true, force: true });
      send(socket, { t: 'ao-no', reason: why ?? 'That identity isn’t the one this computer belongs to' });
      return void socket.close(1000);
    }
    saveIdentity(path.join(dir, STANDBY_IDENTITY), identity);
    keepOnlyReplica(dir, stage);
    // Where you are: the app that fed it (the lease corrects it when another of your devices is you).
    writeAlwaysOn(dir, { v: 1, at: { id: deviceId(cert), name: cert.name.slice(0, 64) }, since: this.now() });
    send(socket, { t: 'ao-done', peerId: machines.set.owner().peerId });
    socket.close(1000);
  }

  /** On a computer no longer allowed to stand in: its standby copy and replicas go (it keeps you if it is you now: your app takes you back). */
  private forgetStandby(socket: MessageSocket): Promise<void> {
    if (!this.holding()) {
      rmSync(path.join(this.opts.dir, STANDBY_IDENTITY), { force: true });
      dropReplicas(this.opts.dir);
    }
    send(socket, { t: 'ao-done', peerId: this.opts.machines.set.owner().peerId });
    socket.close(1000);
    return Promise.resolve();
  }

  /** An app of yours takes you back from `at` while it's a computer without the app (it answers: lease.ts asked). */
  reclaims(at: string): boolean {
    return !this.opts.demo && !this.busy && this.isApp() && this.isComputer(at) && this.now() - this.reclaimTried >= RECLAIM_RETRY_MS;
  }

  async reclaim(at: string): Promise<void> {
    this.reclaimTried = this.now();
    try {
      await this.make('here');
      // Fed again at once: it keeps your identity from the handover, and gets a replica now.
      this.fed.delete(at);
      this.opts.log?.('always-on: your device is awake again, so you are here on the network');
    } catch (err) {
      this.opts.log?.(`always-on: couldn't take you back yet: ${words(err)}`);
    }
  }

  /** The lease keeper (lease.ts), to renew at once when this install just became you. */
  attach(keeper: LeaseHandle): void {
    this.keeper = keeper;
  }

  /**
   * Another peer runs your network now (it said so, or the lease names it): show it through that one.
   * An install that is you never follows (the lease settles two of you); nor one standing in.
   */
  follow(holder: { id: string; name: string }): void {
    if (this.opts.demo || this.holding() || this.at() === holder.id || this.standingIn()) return;
    if (holder.id === deviceId(this.opts.machines.set.self() ?? { device: '' })) return;
    writeAlwaysOn(this.opts.dir, { v: 1, at: { id: holder.id, name: holder.name.slice(0, 64) }, since: this.now() });
    this.opts.log?.(`always-on: ${holder.name} runs your network now; showing it through there`);
    this.opts.onChange?.();
  }

  /**
   * Peers take turns standing in (BLG-1337): the one first by device id waits the usual time, each
   * next one two lease rounds more, so the first's lease is found before the next would start.
   */
  takeoverDelayMs(): number {
    const { set } = this.opts.machines;
    const self = set.self();
    if (!self) return 0;
    const at = this.at();
    const peers = set.devices().filter((c) => kindOf(c) === 'peer' && deviceId(c) !== at).map((c) => c.device).sort();
    // A computer without the app goes after every device of yours with the app (BLG-1440): it's you only while they all sleep.
    if (kindOf(self) === 'computer') return (peers.length + 1) * 2 * RENEW_MS;
    if (!set.isPeer) return 0;
    return Math.max(0, peers.indexOf(self.device)) * 2 * RENEW_MS;
  }

  /**
   * This peer is going away cleanly (the daemon stops): your network moves to the peer heard from
   * most lately, as a handover, so it takes over in seconds with nothing lost. Resolves with its name,
   * or undefined when there is none to give it to (then a peer takes over after the usual wait).
   */
  release(budgetMs = 20_000): Promise<string | undefined> {
    if (this.opts.demo || !this.holding() || !this.isApp()) return Promise.resolve(undefined);
    const next = this.successor();
    if (!next) return Promise.resolve(undefined);
    const run = this.turn.then(async () => {
      if (!this.holding()) return undefined;
      try {
        await this.handTo(next);
      } finally {
        this.busy = undefined;
        this.opts.onChange?.();
      }
      return next.name;
    });
    this.turn = run.catch(() => undefined);
    const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), budgetMs).unref?.());
    return Promise.race([run.catch((err: unknown) => void this.opts.log?.(`always-on: couldn't hand your network to ${next.name}: ${words(err)}`)), timeout]);
  }

  /** The peer of yours heard from most lately, to hand your network to; else a computer allowed to stand in that answered lately (BLG-1440). */
  private successor(): MachineRecord | undefined {
    const { machines } = this.opts;
    const heard = (r: MachineRecord): number => machines.lastHeard(deviceId(r.cert)) ?? 0;
    const now = this.now();
    const lately = (r: MachineRecord, ms: number): boolean => machines.drives(r) && now - heard(r) < ms;
    const newest = (rs: MachineRecord[]): MachineRecord | undefined => rs.sort((a, b) => heard(b) - heard(a))[0];
    const all = machines.book.all();
    const standbys = this.standbys();
    return newest(all.filter((r) => kindOf(r.cert) === 'peer' && lately(r, Math.max(TAKEOVER_MS, LATELY_MS)))) ?? newest(all.filter((r) => kindOf(r.cert) === 'computer' && standbys.includes(deviceId(r.cert)) && lately(r, LATELY_MS)));
  }

  /** This install is you on the network now. */
  holding(): boolean {
    return this.at() === undefined && this.opts.machines.set.holdsIdentity;
  }

  /** Who this install stands in for, while it does. */
  standingIn(): { id: string; name: string } | undefined {
    const w = whereabouts(this.opts.dir);
    return w.here ? w.standIn : undefined;
  }

  /**
   * Your identity as the lease is read and written with: the one this install holds, or, while your
   * Always On is elsewhere, this install's standby (this Mac's own copy, or a computer that stood down).
   */
  leaseIdentity(): Identity | undefined {
    if (this.holding()) return this.opts.you.current();
    const owner = this.opts.machines.set.owner().peerId;
    return standbyIdentity(this.opts.dir, owner) ?? readIdentityFile(path.join(this.opts.dir, IDENTITY_FILE), owner);
  }

  /** This install could stand in now: your Always On is elsewhere, and it has your identity and a network to run. */
  canStandIn(): boolean {
    return this.at() !== undefined && this.leaseIdentity() !== undefined && (latestReplica(this.opts.dir) !== undefined || networkFiles(this.opts.dir).length > 0);
  }

  /**
   * Your Always On has been down for long: this install becomes you, from the last replica it has
   * (this Mac), or its own files (a computer that stood down), and says so.
   */
  standIn(): Promise<void> {
    const next = this.turn.then(async () => {
      const at = whereabouts(this.opts.dir);
      const identity = this.leaseIdentity();
      if (at.here || !identity) return;
      // Every takeover is for good (BLG-1337, BLG-1440): nothing hands back. A computer without the app
      // that took over is taken back from by the first app of yours that's awake (reclaim).
      const replica = latestReplica(this.opts.dir);
      // This computer's own identity, with its friends, is kept before yours takes its place (BLG-1477).
      parkIdentity(this.opts.dir, identity.peerId);
      if (replica) installReplica(this.opts.dir, replica);
      // On the newest trust levels, Ask Me For and policy, as the replica carried them (BLG-848).
      const carried = replica ? stagedEnd(this.opts.dir, replica, STANDBY)?.settings : undefined;
      this.opts.settings.save({ ...(carried ?? {}), network: true });
      if (carried) this.opts.settingsChanged?.();
      this.opts.pinAddress(this.opts.you.identity);
      writeAlwaysOn(this.opts.dir, { v: 1, at: 'here', since: this.now() });
      // You here for good: identity.json is yours after a restart too, and this install's phones stay its own.
      this.opts.machines.set.release(this.opts.phones());
      saveIdentity(path.join(this.opts.dir, IDENTITY_FILE), identity);
      this.opts.you.swap(identity);
      await this.opts.network()?.set(true).catch((err: unknown) => this.opts.log?.(`always-on: couldn't take over: ${words(err)}`));
      this.opts.log?.(`always-on: ${at.name} went quiet, so ${this.opts.machines.hereName()} is you on the network now`);
      this.opts.onChange?.();
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /**
   * Another install of yours holds a newer lease: this one stops being you. A stand-in hands back
   * what came meanwhile; anything else just stops, keeping its files for when it's given back.
   */
  standDown(holder: { id: string; name: string }): Promise<void> {
    if (this.standingIn()?.id === holder.id) return this.handBack();
    const next = this.turn.then(async () => {
      if (!this.holding()) return;
      await this.opts.network()?.set(false);
      writeAlwaysOn(this.opts.dir, { v: 1, at: holder, since: this.now() });
      this.opts.log?.(`always-on: ${holder.name} is you on the network now; this one stopped`);
      this.opts.onChange?.();
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** Your Always On answers again: what this stand-in got meanwhile goes back to it, merged. */
  handBack(): Promise<void> {
    const next = this.turn.then(async () => {
      const standIn = this.standingIn();
      const r = standIn ? this.opts.machines.book.get(standIn.id) : undefined;
      if (!standIn || !r) return;
      try {
        await this.handTo(r, { merge: true });
      } finally {
        this.busy = undefined;
        this.opts.onChange?.();
      }
    });
    this.turn = next.catch(() => undefined);
    return next;
  }

  /** Keep this Mac's replica of your network fresh (asked of your Always On every few minutes while it answers). */
  refreshStandby(): Promise<boolean> {
    const next = this.turn.then(async () => {
      const id = this.at();
      const r = id ? this.opts.machines.book.get(id) : undefined;
      if (!r || !this.opts.machines.drives(r) || !this.leaseIdentity()) return false;
      const stage = newStage();
      const socket = await this.opts.machines.openLink(r);
      const rd = reader(socket);
      send(socket, { t: 'always-on', op: 'replica', stage });
      const why = await this.receive(socket, rd, stage, STANDBY);
      send(socket, why ? { t: 'ao-no', reason: why } : { t: 'ao-done', peerId: this.opts.machines.set.owner().peerId });
      socket.close(1000);
      if (why) {
        this.opts.log?.(`always-on: no fresh replica from ${r.name}: ${why}`);
        return false;
      }
      keepOnlyReplica(this.opts.dir, stage);
      return true;
    });
    this.turn = next.catch(() => undefined);
    return next.catch(() => false);
  }

  /** On your Always On: your app asks for a replica of your network (never your identity). */
  private async sendReplica(socket: MessageSocket, rd: ReturnType<typeof reader>, stage: string | undefined): Promise<void> {
    if (!stage || !this.holding()) {
      send(socket, { t: 'ao-no', reason: `${this.opts.machines.hereName()} isn’t you on the network.` });
      return void socket.close(1000);
    }
    this.sendBundle(socket, stage, { replica: true });
    await rd.next(this.opts.stepMs ?? STEP_MS);
    socket.close(1000);
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
}

// ---- the API's way in (machine-handlers.ts)

const all = new WeakMap<object, AlwaysOn>();
export const attachAlwaysOn = (session: object, a: AlwaysOn): void => void all.set(session, a);
export const detachAlwaysOn = (session: object): void => void all.delete(session);
export const alwaysOnOf = (session: object): AlwaysOn | undefined => all.get(session);
export function needAlwaysOn(session: object): AlwaysOn {
  const a = all.get(session);
  if (!a) throw new Error('Always On needs the Beluga daemon running.');
  return a;
}
