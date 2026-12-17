import { TEAM_RELAY_HELLO, type TeamRelaySource, TeamSatellite } from '../core/team/account.js';
import type { MessageSocket } from '../net/transport.js';
import type { MachineRecord } from './book.js';

/**
 * Your team-ups from a computer that isn't you on the network now (BLG-1476, core/team/account.ts).
 * While another computer of yours is you, this one keeps a relay link to it, as the friends link
 * does (friends.ts): its projects' team frames come in and go out through it, and the team service
 * here runs as a satellite. When you move, the link follows; when this computer is you, it has none.
 */

const BACKOFF_MS = [500, 2_000, 5_000, 15_000, 30_000, 60_000] as const;
const CHECK_MS = 5_000;

export interface TeamRelayLinkOptions {
  readonly machines: {
    book: { get(id: string): MachineRecord | undefined };
    drives(r: MachineRecord): boolean;
    openLink(r: MachineRecord): Promise<MessageSocket>;
    /** This computer's id among your devices ('here' while it has none). */
    here(): { readonly id: string };
  };
  /** The computer that is you, when it isn't this one. */
  readonly at: () => string | undefined;
  readonly backoffMs?: readonly number[];
  readonly checkMs?: number;
  readonly log?: (line: string) => void;
}

export class TeamRelayLink implements TeamRelaySource {
  private target?: string;
  private sat?: TeamSatellite;
  /** The satellite has heard the hub once: the team service may start on it. */
  private ready = false;
  private socket?: MessageSocket;
  private timer?: NodeJS.Timeout;
  private checker?: NodeJS.Timeout;
  private attempt = 0;
  private stopped = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly opts: TeamRelayLinkOptions) {}

  here(): string | undefined {
    const id = this.opts.machines.here().id;
    return id === 'here' ? undefined : id;
  }

  satellite(): TeamSatellite | undefined {
    return this.ready ? this.sat : undefined;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  start(): void {
    this.check();
    this.checker = setInterval(() => this.check(), this.opts.checkMs ?? CHECK_MS);
    this.checker.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.checker);
    this.drop('Beluga is shutting down');
  }

  /** You may have moved (always-on.ts says so): follow. */
  check(): void {
    if (this.stopped) return;
    const at = this.opts.at();
    if (at === this.target) {
      if (at && !this.socket && !this.timer) this.connect();
      return;
    }
    this.drop('You moved to another computer');
    this.target = at;
    this.attempt = 0;
    this.ready = false;
    this.sat = at ? new TeamSatellite('', () => this.name()) : undefined;
    const sat = this.sat;
    sat?.once('state', () => {
      if (this.sat !== sat) return;
      this.ready = true;
      this.changed();
    });
    this.changed();
    if (at) this.connect();
  }

  private name(): string {
    return (this.target && this.opts.machines.book.get(this.target)?.name) || 'The computer that is you';
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  private connect(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const id = this.target;
    const record = id ? this.opts.machines.book.get(id) : undefined;
    if (this.stopped || !record || !this.opts.machines.drives(record)) return;
    this.opts.machines.openLink(record).then(
      (socket) => {
        if (this.stopped || this.target !== id) return socket.close(1000);
        this.socket = socket;
        socket.on('error', () => undefined);
        socket.once('close', () => {
          if (this.socket !== socket) return;
          this.socket = undefined;
          this.retry();
        });
        socket.send(TEAM_RELAY_HELLO);
        this.attempt = 0;
        this.sat?.setPort(socket);
      },
      (err: unknown) => {
        this.opts.log?.(`team relay: couldn't reach ${record.name}: ${err instanceof Error ? err.message : String(err)}`);
        this.retry();
      },
    );
  }

  private retry(): void {
    if (this.stopped || !this.target) return;
    const wait = this.opts.backoffMs ?? BACKOFF_MS;
    const ms = wait[Math.min(this.attempt, wait.length - 1)]!;
    this.attempt += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), ms);
    this.timer.unref?.();
  }

  private drop(reason: string): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.sat?.setPort(undefined);
    socket?.close(1000, reason);
  }
}
