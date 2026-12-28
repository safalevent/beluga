import { networkInterfaces } from 'node:os';
import { LateWatch } from '../../core/awake-clock.js';
import type { NetReach } from './views.js';

/**
 * Keeping the Mac on the network after it sleeps or its network changes (BLG-1594).
 *
 * The DHT node keeps what it learned about the network it started on: its public address, and
 * whether it sits behind a firewall. dht-rpc doesn't check that again after a wake or a change of
 * network (a VPN going away, another Wi-Fi), so every connection it tries after that fails, for
 * hours, while it still announces itself. Nothing else notices: each link only sees its own dials fail.
 *
 * This watch notices three things, every `tickMs`:
 * - the Mac woke (a tick came much later than planned, and not because the engine was stalled),
 * - the network interfaces changed (their addresses),
 * - nobody this Mac wants to be linked with is linked, for a long time.
 * After a wake or a change it redials everyone at once (`kick`). When still nobody is linked a little
 * later, or nobody was for `stuckMs`, it asks for a fresh node (`renew`): links, the door and
 * invitations listen again on it. Being cut off for long renews again, waiting twice as long each
 * time, up to `maxStuckMs`. A Mac with a working link is never renewed: that would drop it.
 */

/** How this Mac is doing on the network, for the self bar: absent while fine. */
export type Reach = NetReach;

export interface NetWatchOptions {
  /** How often to look. */
  readonly tickMs: number;
  /** After a wake or a network change: how long the redial gets before the node is renewed. */
  readonly checkAfterMs: number;
  /** Nobody linked this long: renew (then twice as long each time, up to `maxStuckMs`). */
  readonly stuckMs: number;
  readonly maxStuckMs: number;
  /** The network's addresses now (os.networkInterfaces by default); a different value is a change. */
  readonly fingerprint?: () => string;
  /** Someone is wanted over the node, and nobody is linked over it. */
  readonly isolated: () => boolean;
  /** Nobody is linked in any way (over a factory's tailnet door neither): only then does the reach say so. Default: `isolated`. */
  readonly alone?: () => boolean;
  /** Redial everyone not linked, now. */
  readonly kick: (why: string) => void;
  /** Swap in a fresh DHT node. */
  readonly renew: (why: string) => Promise<void>;
  /** The reach changed (the summary shows it). */
  readonly onReach?: (reach: Reach | undefined) => void;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

/** A tick this many times its period after the last one means the Mac slept, or the engine was stalled. */
const LATE = 3;

/** The addresses of the interfaces that are up, sorted: what a change of network changes. */
export function interfaceFingerprint(list = networkInterfaces()): string {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(list)) {
    for (const a of addrs ?? []) {
      // Loopback and link-local (fe80::, 169.254.) addresses come and go without a new route out.
      if (a.internal || a.address.startsWith('fe80:') || a.address.startsWith('169.254.')) continue;
      out.push(`${name}=${a.address}`);
    }
  }
  return out.sort().join(',');
}

export class NetWatch {
  private readonly now: () => number;
  private readonly fingerprint: () => string;
  private timer: NodeJS.Timeout | undefined;
  private late: LateWatch;
  private lastPrint: string;
  /** When to check whether a kick worked (after a wake or a change). */
  private checkAt: number | undefined;
  /** Since when nobody is linked. */
  private isolatedSince: number | undefined;
  private lastRenewAt: number | undefined;
  private stuckWait: number;
  private renewing = false;
  private reach: Reach | undefined;
  private stopped = false;

  constructor(private readonly opts: NetWatchOptions) {
    this.now = opts.now ?? Date.now;
    this.fingerprint = opts.fingerprint ?? interfaceFingerprint;
    this.late = new LateWatch(opts.tickMs, this.now);
    this.lastPrint = this.safePrint();
    this.stuckWait = opts.stuckMs;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.late = new LateWatch(this.opts.tickMs, this.now);
    this.timer = setInterval(() => this.tick(), this.opts.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** How it is now (the self bar). */
  get state(): Reach | undefined {
    return this.reach;
  }

  /** One look (the interval calls it; tests call it too). */
  tick(): void {
    if (this.stopped) return;
    const now = this.now();
    const { slept, stalled } = this.late.look();
    const tooLate = this.opts.tickMs * (LATE - 1);
    const woke = slept > tooLate;
    if (stalled > this.opts.tickMs) this.opts.log?.(`network: the engine was stalled for ${Math.round(stalled / 1000)} s (the computer didn’t sleep): links stay`);
    const print = this.safePrint();
    const changed = print !== this.lastPrint;
    this.lastPrint = print;
    if (woke || changed) {
      const why = woke ? 'the computer woke' : 'the network changed';
      this.opts.log?.(`network: ${why}, linking up again`);
      this.opts.kick(why);
      this.checkAt = now + this.opts.checkAfterMs;
    }
    const isolated = this.opts.isolated();
    if (!isolated) {
      this.isolatedSince = undefined;
      this.checkAt = undefined;
      this.stuckWait = this.opts.stuckMs;
    } else {
      this.isolatedSince ??= now;
      if (this.checkAt !== undefined && now >= this.checkAt) {
        this.checkAt = undefined;
        this.renew('still nobody linked after the wake or network change');
      } else if (now - Math.max(this.isolatedSince, this.lastRenewAt ?? 0) >= this.stuckWait) {
        this.renew(`nobody linked for ${Math.round((now - this.isolatedSince) / 60_000)} min`);
        this.stuckWait = Math.min(this.stuckWait * 2, this.opts.maxStuckMs);
      }
    }
    this.setReach(this.reachNow(now, isolated && (this.opts.alone?.() ?? true)));
  }

  private reachNow(now: number, isolated: boolean): Reach | undefined {
    if (!isolated) return undefined;
    if (this.renewing || this.checkAt !== undefined || (this.lastRenewAt !== undefined && now - this.lastRenewAt < this.opts.checkAfterMs)) return 'reconnecting';
    if (this.isolatedSince !== undefined && now - this.isolatedSince >= this.opts.stuckMs) return 'unreachable';
    return undefined;
  }

  private renew(why: string): void {
    if (this.renewing) return;
    this.renewing = true;
    this.lastRenewAt = this.now();
    this.opts.log?.(`network: starting a fresh connection to the network (${why})`);
    void this.opts
      .renew(why)
      .catch((err: unknown) => this.opts.log?.(`network: the fresh connection didn't start: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        this.renewing = false;
        this.lastRenewAt = this.now();
      });
  }

  private setReach(reach: Reach | undefined): void {
    if (reach === this.reach) return;
    this.reach = reach;
    this.opts.onReach?.(reach);
  }

  private safePrint(): string {
    try {
      return this.fingerprint();
    } catch {
      // Constructor: not read yet.
      return (this.lastPrint as string | undefined) ?? '';
    }
  }
}
