import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { INSTALL_TAILSCALE, TailscaleReach } from '../daemon/reach/tailscale.js';
import { TAILSCALE_UP } from '../external/adapters/reach.js';
import type { FactoryAway } from '../shared/factory-away.js';

/** Why a factory's link is down, from what Tailscale on this computer says, and what brings it back. */

interface TailscaleStatus {
  readonly BackendState?: string;
  readonly AuthURL?: string;
  readonly Self?: { readonly Online?: boolean };
  readonly Peer?: Readonly<Record<string, { readonly DNSName?: string; readonly TailscaleIPs?: readonly string[]; readonly Online?: boolean }>> | null;
}

/** The factory's host in its tailnet door ("lucebox.tail1.ts.net:7643"). */
export const doorHost = (address: string): string => address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** What `tailscale status --json` says about reaching `host`; undefined: Tailscale isn't what's in the way (or it can't tell yet). */
export function readAway(status: TailscaleStatus, host: string): FactoryAway | undefined {
  if (status.BackendState === 'NeedsLogin') return 'tailscale_login';
  if (status.BackendState === 'Stopped' || status.BackendState === 'NoState') return 'tailscale_off';
  // Starting, waiting for an admin's approval, or this computer has no internet: every peer looks off then.
  if (status.BackendState !== 'Running' || status.Self?.Online === false) return undefined;
  const peer = Object.values(status.Peer ?? {}).find((p) => p.DNSName?.replace(/\.$/, '').toLowerCase() === host || p.TailscaleIPs?.includes(host));
  if (!peer) return 'tailscale_account';
  return peer.Online === false ? 'factory_off_tailscale' : undefined;
}

type Ask = (args: readonly string[]) => Promise<{ readonly code: number; readonly out: string; readonly err: string }>;
const askTailscale: Ask = (args) => new TailscaleReach().ask(args);

async function statusOf(ask: Ask): Promise<TailscaleStatus | FactoryAway> {
  let out: string;
  try {
    ({ out } = await ask(['status', '--json']));
  } catch (err) {
    return (err as { code?: unknown }).code === 'NOT_INSTALLED' ? 'tailscale_missing' : 'tailscale_off';
  }
  try {
    return JSON.parse(out) as TailscaleStatus;
  } catch {
    // No answer: the program is there and Tailscale itself isn't running.
    return 'tailscale_off';
  }
}

/** Whether Tailscale here is why the factory at this door can't be reached. */
export async function tailnetAway(address: string, ask: Ask = askTailscale): Promise<FactoryAway | undefined> {
  const status = await statusOf(ask);
  return typeof status === 'string' ? status : readAway(status, doorHost(address));
}

const WINDOWS_APP = 'C:\\Program Files\\Tailscale\\tailscale-ipn.exe';

function openTailscaleApp(): Promise<void> {
  if (process.platform === 'darwin') {
    return new Promise((resolve, reject) => execFile('open', ['-a', 'Tailscale'], (err) => (err ? reject(new Error(`Tailscale didn’t open. Open it yourself, or run ${TAILSCALE_UP} in a terminal.`)) : resolve())));
  }
  if (process.platform === 'win32' && existsSync(WINDOWS_APP)) {
    spawn(WINDOWS_APP, [], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
    return Promise.resolve();
  }
  return Promise.reject(new Error(`Run ${TAILSCALE_UP} in a terminal to connect Tailscale.`));
}

/** Put right what this computer can: Tailscale turned on, or its app opened. A login answers with the page to open. */
export async function fixTailnet(away: FactoryAway, ask: Ask = askTailscale): Promise<{ readonly login?: string }> {
  if (away === 'tailscale_missing') throw new Error(INSTALL_TAILSCALE);
  if (away === 'tailscale_off') {
    const up = await ask(['up']).catch(() => undefined);
    if (up?.code !== 0) await openTailscaleApp();
    return {};
  }
  if (away === 'tailscale_login') {
    // `up` waits for the login and prints its page; the status has that page too, a moment later.
    void ask(['up']).catch(() => undefined);
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 750));
      const status = await statusOf(ask);
      if (typeof status !== 'string' && status.AuthURL?.startsWith('https://')) return { login: status.AuthURL };
    }
    await openTailscaleApp();
  }
  if (away === 'tailscale_account') await openTailscaleApp();
  return {};
}

/** A short drop says only Reconnecting: no cause before this long. */
const QUIET_MS = 3_000;
/** Down this long with no cause found: Can't Reach. */
const UNKNOWN_MS = 30_000;

interface Down {
  readonly since: number;
  away?: FactoryAway;
  timer?: NodeJS.Timeout;
  checking?: boolean;
}

/** The factories whose link is down, since when and why. Asked again at each failed try to link. */
export class FactoryAways {
  private readonly downs = new Map<string, Down>();
  private readonly refused = new Set<string>();

  constructor(
    private readonly opts: {
      readonly read: (address: string) => Promise<FactoryAway | undefined>;
      /** A factory's reason changed. */
      readonly changed: (id: string) => void;
      readonly now?: () => number;
    },
  ) {}

  reason(id: string): FactoryAway | undefined {
    return this.downs.get(id)?.away;
  }

  /** How the last dial of its tailnet door ended: refused at the port means its computer answers. */
  dialed(id: string, refused: boolean): void {
    if (refused) this.refused.add(id);
    else this.refused.delete(id);
  }

  /** Its link is down (told again at each failed try). `address`: its tailnet door, when it's locked to one. */
  down(id: string, address: string | undefined): void {
    const now = this.opts.now ?? Date.now;
    const d = this.downs.get(id) ?? { since: now() };
    this.downs.set(id, d);
    if (d.timer || d.checking) return;
    d.timer = setTimeout(() => {
      d.timer = undefined;
      void this.check(id, d, address);
    }, Math.max(0, QUIET_MS - (now() - d.since)));
    d.timer.unref?.();
  }

  /** Linked again, left, or being brought back by hand: nothing is said until it is down for a while again. */
  clear(id: string): void {
    clearTimeout(this.downs.get(id)?.timer);
    this.downs.delete(id);
    this.refused.delete(id);
  }

  stop(): void {
    for (const id of [...this.downs.keys()]) this.clear(id);
  }

  private async check(id: string, d: Down, address: string | undefined): Promise<void> {
    d.checking = true;
    const found = address ? await this.opts.read(address).catch(() => undefined) : undefined;
    d.checking = false;
    if (this.downs.get(id) !== d) return;
    const late = (this.opts.now ?? Date.now)() - d.since >= UNKNOWN_MS;
    const away = found ?? (address && this.refused.has(id) ? 'beluga_stopped' : late ? 'unknown' : undefined);
    if (away === d.away) return;
    d.away = away;
    this.opts.changed(id);
  }
}
