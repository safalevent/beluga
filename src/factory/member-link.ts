import { type DaemonFrame, IPC_VERSION, encodeFrame, parseDaemonFrame } from '../ipc/protocol.js';
import { LINK_TOKEN } from '../machines/door.js';
import type { MessageSocket } from '../net/transport.js';
import { applyEvents } from '../shared/factory-events.js';
import type { FactoryView } from '../shared/factory.js';
import type { AskPort } from '../machines/factory-asks.js';
import { MAX_FEED_CHARS, tooBigToAnswer } from '../ipc/link-limits.js';
import { mayHaveRun, safeToRepeat } from '../ipc/repeat-safe.js';

/**
 * A member daemon's one link to a factory (BLG-1640, decision live-link-lean). Not one per window,
 * screen or call: every call on the factory goes over it, each with its own id, and the factory
 * pushes its view on it: whole once (factory_snapshot), then as versioned change events. A missed
 * version asks for one snapshot. Its hello asks for the feed, so no domain state comes over it.
 *
 * Quiet when idle (BLG-1677): no polling, only a ping that backs off to once a minute while all is
 * well; a ping not answered (the Mac slept, the network went) drops the link, and the next link
 * starts with a fresh snapshot. When the network changed, `check` asks at once. A drop: the factory shows Reconnecting, it links again with backoff
 * and jitter, and calls made meanwhile wait for it (up to their timeout). A call in flight that only reads waits with them and goes again; any other fails, saying it may have run (BLG-1724).
 */

/** How the link stands, for the factory's row: linked, linking again after a drop, or given up (no longer a member). */
export type FactoryLinkState = 'online' | 'reconnecting' | 'offline';

export interface FactoryLinkOptions {
  /** A fresh end-to-end link to the factory (Machines.openLink). */
  readonly open: () => Promise<MessageSocket>;
  readonly version: string;
  /** The factory's view as this member sees it, each time it or the link's state changes. */
  readonly onView: (view: FactoryView | undefined, state: FactoryLinkState) => void;
  /** What the member's agents there ask of this computer (BLG-1701); it decides. Unset: it takes no requests. */
  readonly asks?: AskPort;
  /** This computer's name, as its member's agents there may say it. */
  readonly computer?: () => string;
  readonly callTimeoutMs?: number;
  /** Waits before linking again after a drop, in turn (the last repeats). */
  readonly backoffMs?: readonly number[];
  /** The heartbeat: first after this long, doubling while the factory answers, up to `heartbeatMaxMs`. */
  readonly heartbeatMs?: number;
  readonly heartbeatMaxMs?: number;
  /** How long a ping may go unanswered before the link counts as gone. */
  readonly pongMs?: number;
  readonly log?: (line: string) => void;
}

/** What the link has done (tests count links and frames, BLG-1640). */
export interface FactoryLinkStats {
  /** Links opened. */
  links: number;
  /** Calls sent. */
  calls: number;
  /** Heartbeats sent. */
  pings: number;
  /** Snapshots taken (the first, and one per gap or relink). */
  snapshots: number;
  /** Event batches applied. */
  batches: number;
  /** Snapshots this link asked for after a gap. */
  resyncs: number;
  /** Frames this member sent, and bytes heard from the factory. */
  framesOut: number;
  bytesIn: number;
}

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const HEARTBEAT_MS = 15_000;
const HEARTBEAT_MAX_MS = 60_000;
const PONG_MS = 10_000;
/** The same when the network just changed, or a dial just failed: the link is likely gone. */
const CHECK_PONG_MS = 3_000;
/** Closes that won't change by trying again: no longer a member (4010), another protocol (4004), unexpected hello (4001). The next call tries once. */
const FINAL_CODES: ReadonlySet<number> = new Set([4001, 4004, 4010]);
/** What a member hears once the factory let them go (4010), until a link opens again (BLG-1670). */
export const NOT_A_MEMBER = 'You are no longer a member of this factory.';
/** Cap (BLG-1677): calls in flight or waiting for a link. The biggest frame taken from the factory is MAX_FEED_CHARS. */
export const MAX_CALLS = 100;
/** The call a frame answers, read from its start alone. */
const ANSWERS = /^\{"t":"result","id":"([^"\\]{1,200})"/;

/** The factory's own no to a call: it got the call, and says why it did not do it. Any other failure is the link's. */
export class FactorySaidNo extends Error {}

interface Pending {
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface Waiting extends Pending {
  readonly id: string;
  readonly method: string;
  readonly args: readonly unknown[];
}

const unref = (t: NodeJS.Timeout): NodeJS.Timeout => {
  t.unref?.();
  return t;
};

export class FactoryLink {
  readonly stats: FactoryLinkStats = { links: 0, calls: 0, pings: 0, snapshots: 0, batches: 0, resyncs: 0, framesOut: 0, bytesIn: 0 };
  private socket?: MessageSocket;
  private opening?: Promise<MessageSocket>;
  private readonly pending = new Map<string, Waiting>();
  /** Calls made while there was no link: sent once it's back. */
  private waiting: Waiting[] = [];
  private nextId = 0;
  private v = -1;
  private resyncing = false;
  private current?: FactoryView;
  private retry?: NodeJS.Timeout;
  private failures = 0;
  private closed = false;
  private readonly snapshotWaiters = new Set<() => void>();
  private beat?: NodeJS.Timeout;
  private beatMs = 0;
  private pongTimer?: NodeJS.Timeout;
  /** `check` waits for its answer. */
  private checking = false;
  /** The factory said no for good (4010): the next call tries once, and fails with this at once if it can't link. */
  private finalWhy?: string;

  constructor(private readonly opts: FactoryLinkOptions) {}

  /** The factory as last heard on this link. */
  view(): FactoryView | undefined {
    return this.current;
  }

  get open(): boolean {
    return this.socket?.isOpen === true;
  }

  /** Linked, with the factory's view in hand (links now when it isn't). */
  async ready(timeoutMs = this.opts.callTimeoutMs ?? 20_000): Promise<FactoryView | undefined> {
    await this.connect();
    if (this.v >= 0) return this.current;
    await new Promise<void>((resolve, reject) => {
      const timer = unref(
        setTimeout(() => {
          this.snapshotWaiters.delete(done);
          reject(new Error('The factory didn’t answer in time'));
        }, timeoutMs),
      );
      const done = (): void => {
        clearTimeout(timer);
        resolve();
      };
      this.snapshotWaiters.add(done);
    });
    return this.current;
  }

  /**
   * One call on the factory, as this member, over the one link. Without a link it waits for the next
   * one (linking now), and fails when none comes within its timeout (`timeoutMs`: a call that works for longer).
   */
  call(method: string, args: readonly unknown[], timeoutMs = this.opts.callTimeoutMs ?? 20_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('The link to the factory closed'));
    if (this.pending.size + this.waiting.length >= MAX_CALLS) return Promise.reject(new Error('Too many actions are waiting for the factory: try again in a moment.'));
    const id = `f${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = unref(
        setTimeout(() => {
          this.pending.delete(id);
          this.waiting = this.waiting.filter((w) => w.id !== id);
          reject(new Error('The factory didn’t answer in time'));
        }, timeoutMs),
      );
      const socket = this.socket?.isOpen ? this.socket : undefined;
      if (socket) return this.send(socket, { id, method, args, resolve, reject, timer });
      this.waiting.push({ id, method, args, resolve, reject, timer });
      // Linking now, unless a retry is already on its way.
      if (!this.retry) void this.connect().catch(() => undefined);
    });
  }

  /**
   * The network may have changed under this link (a wake, Tailscale off or on), which closes nothing by
   * itself: an open link has to answer now or it's dropped, and one waiting to link again tries now.
   */
  check(): void {
    if (this.closed) return;
    const socket = this.socket;
    if (socket?.isOpen) {
      if (this.checking) return;
      this.startBeat(socket);
      this.checking = true;
      this.ping(socket, CHECK_PONG_MS);
      return;
    }
    this.failures = 0;
    // Only when a retry waits: a dial under way goes on, and a factory that said no for good isn't asked again.
    if (this.retry) this.connect().catch((err: unknown) => this.opts.log?.(`factory link: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** Gone for good (a factory you left, the app stopping). */
  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    this.stopBeat();
    this.opts.asks?.gone();
    this.socket?.close(1000);
    this.failAll('The link to the factory closed');
    for (const w of this.waiting.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error('The link to the factory closed'));
    }
  }

  private send(socket: MessageSocket, call: Waiting): void {
    this.pending.set(call.id, call);
    this.stats.calls++;
    this.out(socket, { t: 'call', id: call.id, method: call.method, args: [...call.args] });
  }

  private out(socket: MessageSocket, frame: Parameters<typeof encodeFrame>[0]): void {
    this.stats.framesOut++;
    socket.send(encodeFrame(frame));
  }

  /** The open link, or one opened now (one at a time: concurrent callers share it). */
  private connect(): Promise<MessageSocket> {
    if (this.closed) return Promise.reject(new Error('The link to the factory closed'));
    if (this.socket?.isOpen) return Promise.resolve(this.socket);
    clearTimeout(this.retry);
    this.retry = undefined;
    this.opening ??= this.dial().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async dial(): Promise<MessageSocket> {
    let socket: MessageSocket;
    try {
      socket = await this.opts.open();
    } catch (err) {
      // Let go by the factory: its firewall now refuses the dial; say why at once, no retries.
      const why = this.finalWhy;
      this.dropped(why !== undefined);
      throw why ? new Error(why) : err;
    }
    this.stats.links++;
    return new Promise((resolve, reject) => {
      let welcomed = false;
      const timer = unref(
        setTimeout(() => {
          if (welcomed) return;
          socket.close(1000);
          reject(new Error('The factory didn’t answer in time'));
        }, this.opts.callTimeoutMs ?? 20_000),
      );
      socket.on('message', (text) => {
        this.stats.bytesIn += text.length;
        // A frame past the cap is never parsed: the view is asked for again instead.
        if (text.length > MAX_FEED_CHARS) {
          // An answer from an older factory, which doesn't check: its call fails now, not at its timeout.
          const answered = ANSWERS.exec(text.slice(0, 300))?.[1];
          if (answered !== undefined) return this.heard(socket, { t: 'result', id: answered, ok: false, error: tooBigToAnswer(text.length, MAX_FEED_CHARS) });
          this.opts.log?.(`factory link: a frame of ${text.length} characters was too big; asking for the view again`);
          if (welcomed) this.askSnapshot(socket);
          return;
        }
        let frame: DaemonFrame;
        try {
          frame = parseDaemonFrame(text);
        } catch {
          return;
        }
        if (frame.t === 'welcome') {
          welcomed = true;
          clearTimeout(timer);
          this.socket = socket;
          this.failures = 0;
          this.finalWhy = undefined;
          this.v = -1;
          this.resyncing = false;
          this.startBeat(socket);
          // What waited for the link goes now, in the order it was asked.
          for (const w of this.waiting.splice(0)) this.send(socket, w);
          return resolve(socket);
        }
        if (frame.t === 'bye') {
          if (!welcomed) reject(new Error(frame.reason));
          return;
        }
        this.heard(socket, frame);
      });
      socket.once('close', (code) => {
        clearTimeout(timer);
        if (code === 4010) this.finalWhy = NOT_A_MEMBER;
        if (!welcomed) reject(new Error(this.finalWhy ?? 'The factory closed the link'));
        // An old one closing late: the link in use, and the calls on it, stand.
        if (this.socket && this.socket !== socket) return;
        if (this.socket === socket) {
          this.opts.asks?.gone();
          this.socket = undefined;
          this.stopBeat();
        }
        this.dropped(FINAL_CODES.has(code));
      });
      this.out(socket, { t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'cli', version: this.opts.version, caps: [], feed: 'factory', ...(this.opts.asks ? { asks: 1 as const } : {}), ...(this.opts.computer ? { computer: this.opts.computer().slice(0, 80) } : {}) });
    });
  }

  private heard(socket: MessageSocket, frame: DaemonFrame): void {
    if (frame.t === 'pong') {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      this.checking = false;
      return;
    }
    if (frame.t === 'result') {
      const p = this.pending.get(frame.id);
      if (!p) return;
      this.pending.delete(frame.id);
      clearTimeout(p.timer);
      if (frame.ok) p.resolve(frame.value);
      else p.reject(new FactorySaidNo(frame.error ?? 'It failed'));
      return;
    }
    if (frame.t === 'member_ask') {
      const id = String(frame.id).slice(0, 200);
      const say = (reply: Parameters<typeof encodeFrame>[0]): void => {
        if (this.socket === socket && socket.isOpen) this.out(socket, reply);
      };
      this.opts.asks?.heard(id, frame.ask, { ack: (state) => say({ t: 'member_ack', id, state }), answer: (answer) => say({ t: 'member_answer', id, answer }) });
      return;
    }
    if (frame.t === 'member_ask_go') return this.opts.asks?.go?.(String(frame.id));
    if (frame.t === 'member_ask_stop') return this.opts.asks?.stop(String(frame.id));
    if (frame.t === 'factory_snapshot') {
      this.stats.snapshots++;
      this.v = frame.v;
      this.resyncing = false;
      this.current = frame.view;
      this.opts.onView(this.current, 'online');
      for (const done of [...this.snapshotWaiters]) done();
      this.snapshotWaiters.clear();
      return;
    }
    if (frame.t !== 'factory_events') return;
    // A gap (or events before any snapshot): one snapshot, and nothing applied until it comes.
    if (!this.current || frame.v !== this.v + 1) return this.askSnapshot(socket);
    this.v = frame.v;
    this.stats.batches++;
    this.current = applyEvents(this.current, frame.events);
    this.opts.onView(this.current, 'online');
  }

  private askSnapshot(socket: MessageSocket): void {
    if (this.resyncing) return;
    this.resyncing = true;
    this.stats.resyncs++;
    this.out(socket, { t: 'factory_resync' });
  }

  /** A ping that backs off while the factory answers; one not answered in time drops the link. */
  private startBeat(socket: MessageSocket): void {
    this.stopBeat();
    this.beatMs = this.opts.heartbeatMs ?? HEARTBEAT_MS;
    const next = (): void => {
      this.beat = unref(
        setTimeout(() => {
          if (this.socket !== socket || !socket.isOpen) return;
          this.ping(socket, this.opts.pongMs ?? PONG_MS);
          this.beatMs = Math.min(this.beatMs * 2, this.opts.heartbeatMaxMs ?? HEARTBEAT_MAX_MS);
          next();
        }, this.beatMs),
      );
    };
    next();
  }

  /** One ping; the link is dropped when nothing answers it in time. */
  private ping(socket: MessageSocket, pongMs: number): void {
    this.stats.pings++;
    this.out(socket, { t: 'ping', id: `hb${this.stats.pings}` });
    clearTimeout(this.pongTimer);
    this.pongTimer = unref(
      setTimeout(() => {
        this.opts.log?.('factory link: no answer to its heartbeat; linking again');
        socket.terminate();
      }, pongMs),
    );
  }

  private stopBeat(): void {
    clearTimeout(this.beat);
    clearTimeout(this.pongTimer);
    this.beat = undefined;
    this.pongTimer = undefined;
    this.checking = false;
  }

  /** The link went (or never came): calls in flight go again or fail, the factory shows Reconnecting, and it links again later (not when the factory said no for good). */
  private dropped(final = false): void {
    // Not for a link closed for good: nothing goes again, and the factory's reason stands.
    if (!final && !this.closed) this.keepReads();
    this.failAll(this.finalWhy ?? (final || this.closed ? 'The factory closed the link' : mayHaveRun('the factory')));
    this.v = -1;
    this.resyncing = false;
    if (this.closed) return;
    this.opts.onView(this.current, final ? 'offline' : 'reconnecting');
    if (final) {
      for (const w of this.waiting.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error(this.finalWhy ?? 'The factory closed the link'));
      }
      return;
    }
    if (this.retry) return;
    const steps = this.opts.backoffMs ?? BACKOFF_MS;
    const wait = steps[Math.min(this.failures, steps.length - 1)]!;
    this.failures++;
    // Jitter, so members don't all come back at once after the factory restarts.
    this.retry = unref(
      setTimeout(
        () => {
          this.retry = undefined;
          void this.connect().catch((err: unknown) => this.opts.log?.(`factory link: ${err instanceof Error ? err.message : String(err)}`));
        },
        wait + Math.floor(Math.random() * wait * 0.2),
      ),
    );
  }

  /** Calls in flight that only read wait for the next link, before what was asked after them. */
  private keepReads(): void {
    const again = [...this.pending.values()].filter((p) => safeToRepeat(p.method));
    for (const p of again) this.pending.delete(p.id);
    this.waiting = [...again, ...this.waiting];
  }

  private failAll(why: string): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    this.pending.clear();
  }
}
