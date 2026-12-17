import { hkdfSync } from 'node:crypto';
import type DHT from 'hyperdht';
import { z } from 'zod';
import type { Identity } from '../net/crypto.js';

/**
 * Never two of you, never none (BLG-799, BLG-1440). Whichever install of yours is you on the network
 * holds a lease: a small record on the DHT, under a key only your identity derives, that it renews
 * every 15 seconds ({ holder, name, at }, the DHT's own sequence number orders them). Every install of
 * yours that has your identity can read it, and only those can write it.
 *
 *  - The holder renews it. If it finds a newer lease of another install's (one that took over while it
 *    slept), it stops being you at once (`standDown`): two at once is refused by the lease.
 *  - Another install keeps a standby (always-on.ts). Once the holder hasn't answered it for 45 seconds
 *    and its lease hasn't moved for 45 seconds either, it takes over from the last replica it has.
 *    Your devices with the app take turns; a computer without the app you allowed goes after them all.
 *  - A lease is stale by this install's own clock: when it last saw its sequence number move. Two
 *    devices' clocks that disagree never make one take over from a holder that is up.
 *  - An app of yours that finds a computer without the app holding you takes you back (`reclaim`).
 *  - An install starting up that was you asks the lease first (`mayRun`), so it never comes back on
 *    as a second you while another took over.
 */

/** A lease not seen moving for this long is stale: its holder sleeps or dropped. */
export const TAKEOVER_MS = 45_000;
export const RENEW_MS = 15_000;
/** How often a standby's replica of your network is refreshed. */
export const REPLICA_MS = 10 * 60_000;
/** A lease written this long ago by its own clock is stale whatever this install saw (a holder gone for days). */
const WALL_STALE_MS = 10 * 60_000;
const READ_MS = 8_000;

/** `address` (additive, BLG-1335): where the holder is dialed, so an install that has only your identity finds it. */
export const Lease = z.object({ v: z.literal(1), holder: z.string().regex(/^[0-9a-f]{16}$/), name: z.string().min(1).max(64), at: z.number().int().min(0), address: z.string().regex(/^[0-9a-f]{64}$/).optional().catch(undefined) });
export type Lease = z.infer<typeof Lease> & { readonly seq: number };

/** Where the lease is kept: the DHT, or memory in tests. */
export interface LeaseBoard {
  read(identity: Identity): Promise<Lease | undefined>;
  write(identity: Identity, lease: Omit<Lease, 'seq'>, seq: number): Promise<void>;
}

/** The lease's DHT key pair: HKDF of your identity's seed, 'beluga-lease-v1' (only your identity derives it). */
async function leaseKeyPair(identity: Identity): Promise<{ publicKey: Buffer; secretKey: Buffer }> {
  const DHTClass = (await import('hyperdht')).default;
  const d = identity.privateKey.export({ format: 'jwk' }).d;
  if (!d) throw new Error('Identity key has no private part');
  return DHTClass.keyPair(Buffer.from(hkdfSync('sha256', Buffer.from(d, 'base64url'), Buffer.from('beluga-lease'), Buffer.from('beluga-lease-v1'), 32)));
}

const within = <T>(ms: number, p: Promise<T>): Promise<T | undefined> =>
  Promise.race([p, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms).unref?.())]);

/** The lease on the DHT, through the node this install already runs (the companion's). */
export function dhtLeaseBoard(node: () => Promise<DHT>): LeaseBoard {
  return {
    read: async (identity) => {
      const keyPair = await leaseKeyPair(identity);
      const got = await within(READ_MS, (await node()).mutableGet(keyPair.publicKey, { latest: true }).catch(() => null));
      if (!got) return undefined;
      try {
        const parsed = Lease.omit({}).safeParse(JSON.parse(got.value.toString('utf8')));
        return parsed.success ? { ...parsed.data, seq: got.seq } : undefined;
      } catch {
        return undefined;
      }
    },
    write: async (identity, lease, seq) => {
      const keyPair = await leaseKeyPair(identity);
      await (await node()).mutablePut(keyPair, Buffer.from(JSON.stringify(lease)), { seq });
    },
  };
}

/** What the keeper asks of Always On (always-on.ts). */
export interface LeaseHost {
  /** This install has taken part in an Always On (always-on.json): the others never touch the lease. */
  involved(): boolean;
  holding(): boolean;
  standingIn(): { id: string; name: string } | undefined;
  at(): string | undefined;
  leaseIdentity(): Identity | undefined;
  canStandIn(): boolean;
  standIn(): Promise<void>;
  standDown(holder: { id: string; name: string }): Promise<void>;
  handBack(): Promise<void>;
  refreshStandby(): Promise<boolean>;
  /** The lease names another install than the one this install shows your network through: follow it (BLG-1337). */
  follow?(holder: { id: string; name: string }): void;
  /** How much longer than the wait this install waits before standing in (peers take turns, so only one does, BLG-1337). */
  takeoverDelayMs?(): number;
  /** The keeper, so the host can ask for a round at once (it just became you), or name who it hands you to. */
  attach?(keeper: LeaseHandle): void;
  /** Each round while this install is you: keep the computers allowed to stand in fed (BLG-1440). */
  whileHolding?(): void | Promise<void>;
  /** Whether this install takes you back from `at` (an app of yours, `at` a computer without the app, BLG-1440). */
  reclaims?(at: string): boolean;
  /** Take you back from `at`: it answers, and this install is an app of yours. */
  reclaim?(at: string): Promise<void>;
}

/** What the host may ask of the keeper (always-on.ts). */
export interface LeaseHandle {
  tick(): Promise<void>;
  /** This install hands you to another (a handover, before it lets go): the lease names that one now, so it never finds this one's lease and stands down. */
  handOver(to: { id: string; name: string }): Promise<void>;
}

export interface LeaseOptions {
  readonly host: LeaseHost;
  readonly board: LeaseBoard;
  /** This install, as the lease names it. */
  readonly self: () => { id: string; name: string; address?: string };
  /** When your Always On last answered this install over the link (ms), if it has since it started. */
  readonly heard: (id: string) => number | undefined;
  /** Whether it answers right now (asked when standing in). */
  readonly reachable: (id: string) => Promise<boolean>;
  readonly now?: () => number;
  readonly renewMs?: number;
  readonly takeoverMs?: number;
  /** How often this Mac's replica is refreshed while the Always On answers (10 minutes). */
  readonly replicaMs?: number;
  readonly log?: (line: string) => void;
}

export class LeaseKeeper implements LeaseHandle {
  private timer?: NodeJS.Timeout;
  private readonly startedAt: number;
  private seq = 0;
  private replicaAt = 0;
  private ticking?: Promise<void>;
  /** The newest lease sequence this install saw, and when (its own clock). */
  private seen?: { seq: number; at: number };

  constructor(private readonly opts: LeaseOptions) {
    this.startedAt = this.now();
    opts.host.attach?.(this);
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.renewMs ?? RENEW_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /**
   * Before this install starts your network: undefined when it may, else why not (another install of
   * yours holds a newer lease, renewed lately). Installs that were never an Always On don't ask.
   */
  async mayRun(): Promise<string | undefined> {
    const { host } = this.opts;
    const identity = host.involved() && host.holding() ? host.leaseIdentity() : undefined;
    if (!identity) return undefined;
    const lease = await this.read(identity);
    if (!lease || lease.holder === this.opts.self().id || !this.fresh(lease)) return undefined;
    await host.standDown({ id: lease.holder, name: lease.name });
    return `${lease.name} is you on the network right now: this one waits until it's handed back.`;
  }

  async handOver(to: { id: string; name: string }): Promise<void> {
    const identity = this.opts.host.involved() ? this.opts.host.leaseIdentity() : undefined;
    if (!identity) return;
    const lease = await this.read(identity);
    if (lease) this.seq = Math.max(this.seq, lease.seq);
    await this.renew(identity, { id: to.id, name: to.name });
  }

  /** One round (every minute): renew, stand down, stand in or hand back, whichever is due. */
  tick(): Promise<void> {
    this.ticking ??= this.round().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async round(): Promise<void> {
    const { host } = this.opts;
    const identity = host.involved() ? host.leaseIdentity() : undefined;
    if (!identity) return;
    const lease = await this.read(identity);
    if (lease) this.seq = Math.max(this.seq, lease.seq);
    const self = this.opts.self();
    if (host.holding()) {
      // Someone newer holds it (stood in while this one was away): stop being you.
      if (lease && lease.holder !== self.id && this.fresh(lease)) return void (await host.standDown({ id: lease.holder, name: lease.name }));
      await this.renew(identity, self);
      void host.whileHolding?.();
      // Standing in from before BLG-1440: give it back the moment your Always On answers.
      const standIn = host.standingIn();
      if (standIn && (await this.opts.reachable(standIn.id).catch(() => false))) await host.handBack();
      return;
    }
    const at = host.at();
    if (!at) return;
    // Another install of yours is you now (a peer took over, BLG-1337): show your network through that one.
    if (lease && this.fresh(lease) && lease.holder !== at && lease.holder !== self.id && host.follow) return host.follow({ id: lease.holder, name: lease.name });
    // A computer without the app holds you while your devices slept: an app of yours that's awake takes you back.
    if (host.reclaims?.(at) && host.reclaim) {
      if (await this.opts.reachable(at).catch(() => false)) {
        await host.reclaim(at);
        // You here now: the lease says so in this same round, so nobody finds the computer's and stops.
        if (host.holding()) await this.renew(host.leaseIdentity() ?? identity, self);
        return;
      }
    }
    const heard = this.opts.heard(at);
    // While it answers: keep the replica fresh, and nothing else.
    if (heard !== undefined && this.now() - heard < this.takeoverMs()) {
      if (this.now() - this.replicaAt >= (this.opts.replicaMs ?? REPLICA_MS) && (await host.refreshStandby())) this.replicaAt = this.now();
      return;
    }
    if (!host.canStandIn()) return;
    // Peers take turns: the first waits the usual time, the next a little longer (it finds the first's lease by then).
    const wait = this.takeoverMs() + Math.max(0, host.takeoverDelayMs?.() ?? 0);
    // Still renewed lately: it's up, wherever it is.
    if (lease && this.age(lease) < wait) return;
    // Down: not heard for the wait (counting from this install's start), or its lease stale as long.
    const silent = this.now() - Math.max(heard ?? 0, this.startedAt) >= wait;
    if (!silent && !lease) return;
    // One last try over the link before becoming you.
    if (await this.opts.reachable(at).catch(() => false)) return;
    this.opts.log?.(`lease: ${at} hasn't answered for ${Math.round(wait / 1000)} seconds; this one is you now`);
    await host.standIn();
    await this.renew(identity, self);
  }

  private async renew(identity: Identity, self: { id: string; name: string; address?: string }): Promise<void> {
    this.seq += 1;
    const address = self.address && /^[0-9a-f]{64}$/.test(self.address) ? { address: self.address } : {};
    await this.opts.board.write(identity, { v: 1, holder: self.id, name: self.name.slice(0, 64), at: this.now(), ...address }, this.seq).catch((err: unknown) => this.opts.log?.(`lease: couldn't renew: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** The lease as it is now, noting when its sequence number last moved (this install's clock). */
  private async read(identity: Identity): Promise<Lease | undefined> {
    const lease = await this.opts.board.read(identity).catch(() => undefined);
    if (lease && (!this.seen || lease.seq > this.seen.seq)) this.seen = { seq: lease.seq, at: this.now() };
    return lease;
  }

  /**
   * How long the lease hasn't moved: by this install's clock since it saw it change, so another
   * device's clock never counts; one written longer ago than WALL_STALE_MS by its own clock is old.
   */
  private age(lease: Lease): number {
    const local = this.seen && this.seen.seq === lease.seq ? this.now() - this.seen.at : 0;
    return this.now() - lease.at >= WALL_STALE_MS ? Math.max(local, WALL_STALE_MS) : local;
  }

  private fresh(lease: Lease): boolean {
    return this.age(lease) < this.takeoverMs();
  }

  private takeoverMs(): number {
    return this.opts.takeoverMs ?? TAKEOVER_MS;
  }

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }
}
