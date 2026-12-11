import { networkInterfaces } from 'node:os';
import type { Identity } from '../../net/crypto.js';
import { MAIL_LABEL } from '../../net/mailbox/handler.js';
import { iceText, usableIceServers } from '../../net/mailbox/ice.js';
import { signText } from '../../net/mesh/keys.js';
import type { IceView } from '../../shared/calls.js';

/**
 * TURN credentials for this computer's calls (BLG-1232), from the mailbox Worker's `/v1/ice`
 * (src/net/mailbox/ice.ts): asked for once, signed with your identity key, and kept until shortly
 * before they expire. When there's no mailbox, or it doesn't answer, calls go on with STUN only, as
 * before the relay; a failure is asked again only after a minute, so a call never waits on it twice.
 */

/** Credentials this close to expiring are asked for again. */
export const RENEW_BEFORE_MS = 2 * 3_600_000;
/** After a failed ask, the next one waits this long. */
export const RETRY_AFTER_MS = 60_000;
const TIMEOUT_MS = 5_000;

export interface IceSourceDeps {
  /** The mailbox's URL now (settings, BELUGA_MAILBOX); undefined: none, no relay. */
  readonly url: () => string | undefined;
  readonly identity: Identity;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /** Whether Cloudflare WARP is on here (default: this computer's network interfaces). */
  readonly warp?: () => boolean;
}

/** WARP gives this computer 172.16.0.2 and an address in Cloudflare's 2606:4700:110::/48. */
export function warpIn(interfaces: Readonly<Record<string, readonly { readonly address: string }[] | undefined>>): boolean {
  return Object.values(interfaces).some((list) => (list ?? []).some((a) => a.address === '172.16.0.2' || a.address.toLowerCase().startsWith('2606:4700:110:')));
}

const warpHere = (): boolean => {
  try {
    return warpIn(networkInterfaces());
  } catch {
    return false;
  }
};

export class IceSource {
  private kept: IceView | undefined;
  private failedAt: number | undefined;
  private asking: Promise<IceView | undefined> | undefined;

  constructor(private readonly deps: IceSourceDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The servers for a call now: the relay's when there's one, otherwise none (STUN is the window's). */
  async get(): Promise<IceView> {
    const vpn = (this.deps.warp ?? warpHere)() ? ({ vpn: 'warp' } as const) : {};
    const fresh = await this.credentials();
    return fresh ? { ...fresh, ...vpn } : { iceServers: [], relay: false, ...vpn };
  }

  private credentials(): Promise<IceView | undefined> {
    const now = this.now();
    if (this.kept?.expiresAt !== undefined && this.kept.expiresAt - now > RENEW_BEFORE_MS) return Promise.resolve(this.kept);
    // Just failed: no new ask yet, but what still works is kept (a relayed call must not lose its relay).
    if (this.failedAt !== undefined && now - this.failedAt < RETRY_AFTER_MS) return Promise.resolve(this.kept?.expiresAt !== undefined && this.kept.expiresAt > now ? this.kept : undefined);
    this.asking ??= this.ask().finally(() => {
      this.asking = undefined;
    });
    return this.asking;
  }

  private async ask(): Promise<IceView | undefined> {
    const base = this.deps.url()?.replace(/\/+$/, '');
    if (!base) return undefined;
    const at = this.now();
    const { identity } = this.deps;
    try {
      const res = await (this.deps.fetch ?? fetch)(`${base}/v1/ice`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: identity.publicKey, at, sig: signText(identity, MAIL_LABEL, iceText(identity.peerId, at)) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`it answered ${res.status}`);
      const body = (await res.json()) as { iceServers?: unknown; expiresAt?: unknown };
      const iceServers = usableIceServers(body.iceServers);
      const expiresAt = typeof body.expiresAt === 'number' && body.expiresAt > at ? body.expiresAt : undefined;
      if (!iceServers.some((s) => s.urls.some((u) => u.startsWith('turn'))) || expiresAt === undefined) throw new Error('it gave no TURN servers');
      this.kept = { iceServers, expiresAt, relay: true };
      this.failedAt = undefined;
      return this.kept;
    } catch (err) {
      this.failedAt = this.now();
      this.deps.log?.(`calls: no TURN relay (${err instanceof Error ? err.message : String(err)}), lines use STUN only`);
      // Credentials that still work beat none.
      return this.kept?.expiresAt !== undefined && this.kept.expiresAt > this.now() ? this.kept : undefined;
    }
  }
}
