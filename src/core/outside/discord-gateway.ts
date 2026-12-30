import WebSocket from 'ws';
import type { SocketLike } from '../slack/socket.js';
import { isObj, num, str } from '../sentinel/triggers/types.js';

/**
 * One connection to Discord's Gateway (v10, JSON): hello, identify or resume, heartbeats, and the
 * events. That is all Beluga needs of it, so it is written here on `ws`, which Beluga has already:
 * a full Discord library is 2 MB and a dozen packages for the same few frames.
 */

export const API_VERSION = 10;
/** Messages in servers and direct messages. Not their content: Discord gives that for the ones that mention the bot, and for direct ones, without the privileged intent. */
export const INTENTS = (1 << 9) | (1 << 12);

/** Closed for good: a wrong token, a wrong shard, intents the bot may not have. */
const FATAL: ReadonlyMap<number, string> = new Map([
  [4004, 'Discord doesn’t accept this token. Make a new one on the bot’s page and connect again'],
  [4013, 'Discord refused what the bot asked to hear'],
  [4014, 'Discord refused what the bot asked to hear'],
]);
/** The session is over: identify again, never resume. */
const NEW_SESSION: ReadonlySet<number> = new Set([4003, 4007, 4009]);
/** Any close code but 1000 and 1001 keeps the session, to resume it. */
const KEEP_SESSION = 4900;
const MAX_WAIT_MS = 5 * 60_000;
const FATAL_WAIT_MS = 30 * 60_000;

export interface GatewayDeps {
  readonly token: string;
  /** The Gateway's address now, and how many sessions may still start today (0: when they may again, ms). */
  readonly open: () => Promise<{ readonly url: string; readonly left: number; readonly resetMs: number }>;
  readonly onEvent: (type: string, data: unknown) => void;
  readonly onState: (state: 'connecting' | 'listening' | 'error', error?: string) => void;
  readonly connect?: (url: string) => SocketLike & { close(code?: number): void };
  readonly random?: () => number;
}

interface Resume {
  readonly session: string;
  readonly url: string;
}

export class DiscordGateway {
  private socket?: ReturnType<NonNullable<GatewayDeps['connect']>>;
  private stopped = true;
  private resume?: Resume;
  private seq: number | null = null;
  private beat?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  /** The last heartbeat was answered. */
  private alive = true;
  private failures = 0;
  private tries = 0;

  constructor(private readonly deps: GatewayDeps) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.drop(1000);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const mine = ++this.tries;
    this.deps.onState('connecting');
    let url = this.resume?.url;
    if (!url) {
      try {
        const g = await this.deps.open();
        if (this.stopped || mine !== this.tries) return;
        // Discord turns a bot's token off when it starts too many sessions in a day.
        if (g.left <= 0) return this.again(Math.max(60_000, g.resetMs), 'Discord lets the bot connect again later today');
        url = g.url;
      } catch (err) {
        if (this.stopped || mine !== this.tries) return;
        return this.again((err as { fatal?: boolean }).fatal ? FATAL_WAIT_MS : undefined, err instanceof Error ? err.message : 'Couldn’t reach Discord');
      }
    }
    const make = this.deps.connect ?? ((u: string) => new WebSocket(u, { handshakeTimeout: 15_000 }));
    const socket = make(`${url.replace(/\/+$/, '')}/?v=${API_VERSION}&encoding=json`);
    this.socket = socket;
    this.alive = true;
    socket.on('message', (data) => {
      if (this.socket === socket) this.onFrame(data.toString());
    });
    socket.on('error', () => undefined);
    (socket as unknown as { on(event: 'close', fn: (code?: number) => void): void }).on('close', (code) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      clearTimeout(this.beat);
      if (this.stopped) return;
      const fatal = code === undefined ? undefined : (FATAL.get(code) ?? (code >= 4010 && code <= 4012 ? 'Discord closed the connection' : undefined));
      if (fatal || NEW_SESSION.has(code ?? 0)) this.forget();
      this.again(fatal ? FATAL_WAIT_MS : undefined, fatal);
    });
  }

  private onFrame(text: string): void {
    let m: unknown;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObj(m)) return;
    if (typeof m.s === 'number') this.seq = m.s;
    switch (m.op) {
      case 0:
        return this.onDispatch(str(m.t) ?? '', m.d);
      case 1:
        return this.sendBeat();
      case 7:
        return this.replace();
      case 9: {
        // `true`: this session can still be resumed. Discord asks for a pause of 1 to 5 seconds before the next.
        if (m.d !== true) this.forget();
        this.drop(KEEP_SESSION);
        return this.again(1_000 + this.random() * 4_000);
      }
      case 10: {
        const every = (isObj(m.d) ? num(m.d.heartbeat_interval) : undefined) ?? 41_250;
        this.beatAfter(every * this.random(), every);
        return this.greet();
      }
      case 11:
        this.alive = true;
        return;
    }
  }

  private greet(): void {
    const { token } = this.deps;
    if (this.resume) return this.send(6, { token, session_id: this.resume.session, seq: this.seq });
    this.send(2, { token, intents: INTENTS, properties: { os: process.platform, browser: 'beluga', device: 'beluga' } });
  }

  private onDispatch(type: string, data: unknown): void {
    if (type === 'READY' && isObj(data)) {
      const session = str(data.session_id);
      const url = str(data.resume_gateway_url);
      this.resume = session && url ? { session, url } : undefined;
    }
    if (type === 'READY' || type === 'RESUMED') {
      this.failures = 0;
      this.deps.onState('listening');
    }
    this.deps.onEvent(type, data);
  }

  private beatAfter(ms: number, every: number): void {
    clearTimeout(this.beat);
    this.beat = setTimeout(() => {
      // Nothing came back since the last one: the line is dead, though it looks open.
      if (!this.alive) return this.replace();
      this.alive = false;
      this.sendBeat();
      this.beatAfter(every, every);
    }, ms);
    this.beat.unref?.();
  }

  private sendBeat(): void {
    this.send(1, this.seq);
  }

  private send(op: number, d: unknown): void {
    try {
      this.socket?.send(JSON.stringify({ op, d }));
    } catch {
      // Closing already: `close` follows, and a new one opens.
    }
  }

  private replace(): void {
    this.drop(KEEP_SESSION);
    void this.connect();
  }

  private forget(): void {
    this.resume = undefined;
    this.seq = null;
  }

  private drop(code: number): void {
    const s = this.socket;
    this.socket = undefined;
    clearTimeout(this.beat);
    if (!s) return;
    try {
      s.close(code);
    } catch {
      s.terminate?.();
    }
  }

  private again(ms?: number, error?: string): void {
    this.failures++;
    // A resume that keeps failing: start over.
    if (this.failures > 3) this.forget();
    if (error || this.failures > 2) this.deps.onState('error', error ?? 'The connection to Discord closed');
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(), ms ?? Math.min(MAX_WAIT_MS, 1000 * 2 ** this.failures) * (0.5 + this.random() / 2));
    this.retry.unref?.();
  }

  private random(): number {
    return (this.deps.random ?? Math.random)();
  }
}
