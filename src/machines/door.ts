import type { WebSocket } from 'ws';
import { COMPUTER_CAPS, type ClientFrame, type DaemonFrame, IPC_VERSION, encodeFrame, parseClientFrame, parseDaemonFrame, webUrl } from '../ipc/protocol.js';
import { dialWhy } from '../companion/dial.js';
import type { MessageSocket } from '../net/transport.js';
import type { BringProject } from '../shared/bring.js';
import type { EnvOffer } from '../shared/env-send.js';
import type { PlaceMention } from '../shared/place-mentions.js';
import type { TextRange } from '../shared/text-range.js';
import { mayHaveRun, safeToRepeat } from '../ipc/repeat-safe.js';
import type { StateCache } from './cache.js';
import { FRESH_MS, type FileCache, type RangeAsk, rangeAsk } from './files.js';
import type { Machines } from './machines.js';
import { type MachineOutbox, WAITS } from './outbox.js';
import { laterOf } from '../shared/factory-later.js';

/**
 * The app's door to your computers (BLG-775): a screen of this app opens
 * ws://127.0.0.1:<port>/machine/<id> with this daemon's own token (checked by the daemon server,
 * and never sent on), and from then on speaks the normal app protocol, piped frame by frame over
 * an end-to-end encrypted link to that computer (direct or through its relay). Only those frames
 * cross: the app's UI is always its own build, nothing is served from the computer.
 *
 * When the link drops, the screen stays open: the door dials again with backoff, says hello again,
 * hands the screen the fresh state as a snapshot and re-attaches its terminals and attention, so it
 * catches up by itself. A call the drop cut off goes again once it's back when it only reads, else it
 * says it may have run (BLG-1724). Calls made while it's down are answered at once with why, except a message
 * (outbox.ts WAITS, BLG-1333): it waits in the outbox and sends itself, in order, at the next welcome; and Settle,
 * Archive and Delete on a factory, which wait in factory-later.ts. A computer that
 * forgot this app, or speaks another protocol, closes the screen with its reason.
 *
 * What the computer may ask of this app's screen is only COMPUTER_CAPS (BLG-776): the screen's
 * hello offers no more, and a cap_call beyond them, or openExternal of anything but an http(s)
 * page, is answered no here without reaching the screen.
 */

/** What the app's hello says on the link instead of its token (the computer never reads it there). */
export const LINK_TOKEN = 'over-your-device-link';
const BACKOFF_MS = [300, 1_000, 2_000, 4_000, 8_000, 15_000] as const;
/** Close codes that end a screen rather than reconnect: forgotten, another protocol, wrong token, gone from the book. */
const FINAL = new Set([4003, 4004, 4010, 4404]);

type ScreenFrame = NonNullable<ReturnType<typeof parseClientFrame>>;
type Hello = Extract<ScreenFrame, { t: 'hello' }>;
type CallFrame = Extract<ScreenFrame, { t: 'call' }>;

/** Calls that make a worktree on the computer → its id (BLG-800: the .env ask follows). */
const MAKES_WORKTREE = new Set(['workspaces.startWorktree', 'workspaces.newWorktree', 'workspaces.continueInWorktree', 'workspaces.fork', 'workspaces.moveLand']);
/** The app daemon's own calls on a link carry this id prefix; their answers never reach the screen. */
const OWN_CALL = 'door:';
const OWN_CALL_MS = 30_000;
/** How long a read cut off by a drop waits for the link to come back. */
const AGAIN_MS = 30_000;

export interface DoorOptions {
  /** Waits between tries after the link drops (tests make them short). */
  readonly backoffMs?: readonly number[];
  readonly log?: (line: string) => void;
  /** A screen made a worktree on computer `machineId` (BLG-800). */
  readonly onWorktree?: (machineId: string, workspaceId: string) => void;
  /**
   * A factory asks for a worktree's .env files before it starts the agent there: what's missing, and
   * with `wait` how the ask went. Names only; the daemon here decides, never the screen.
   */
  readonly offerEnv?: (machineId: string, workspaceId: string, wait: boolean) => Promise<EnvOffer>;
  /** The computers' files your screens read, kept on this Mac (files.ts, BLG-791). */
  readonly files?: FileCache;
  /** Each computer's last state, so a screen draws at once and catches up (cache.ts, BLG-792). */
  readonly states?: StateCache;
  /** Messages that wait for a computer that's offline (BLG-1333). */
  readonly outbox?: MachineOutbox;
  readonly now?: () => number;
  /** The projects here that a message to a factory @mentions (bring-mentioned.ts); undefined: none. */
  readonly mentioned?: (text: string) => Promise<BringProject[]> | undefined;
  /** You wrote in a chat on a factory from this computer, or stopped its agent (factory-asks.ts: what its agent may ask here). */
  /** `made`: the chat's id is the factory's answer to words that start one. */
  readonly onSaid?: (factory: string, chat: string, words: string, made?: boolean) => void;
  /** No chat: every agent there. */
  readonly onStopped?: (factory: string, chat?: string) => void;
  /** A message with these offers of projects went to factory `machineId` (bring-courier.ts). */
  readonly offered?: (machineId: string, offers: readonly string[]) => void;
  /** The places a message to computer `machineId` @mentions, as they are known here (mentioned-places.ts). */
  readonly places?: (text: string, machineId: string) => PlaceMention[];
}

/** The calls that send words to an agent → where the words and the options are in their arguments. */
const SAYS: Readonly<Record<string, readonly [words: number, options: number]>> = { 'session.submit': [0, 1], 'workspaces.startChat': [1, 3], 'workspaces.startWorktree': [1, 2] };

/** The chat a call that started one made there: its answer is the id, or the chat. */
const madeChat = (value: unknown): string | undefined => {
  const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : value;
  return typeof id === 'string' && id ? `ws:${id}` : undefined;
};

/** The offers of projects a call carries. */
function offersIn(method: string, args: readonly unknown[]): string[] {
  const at = SAYS[method];
  const bring = at && (args[at[1]] as { readonly bring?: unknown } | null | undefined)?.bring;
  return Array.isArray(bring) ? bring.flatMap((p: { readonly offer?: { readonly id?: unknown } } | null) => (typeof p?.offer?.id === 'string' ? [p.offer.id] : [])) : [];
}

/** The same call, with the projects its words need there and the places they mention. */
function withExtras(frame: CallFrame, extras: { readonly bring?: readonly BringProject[]; readonly places?: readonly PlaceMention[] }): CallFrame {
  const at = SAYS[frame.method]![1];
  const args = Array.from({ length: Math.max(frame.args.length, at + 1) }, (_, i) => frame.args[i] ?? null);
  args[at] = { ...(args[at] as object | null), ...extras };
  return { ...frame, args };
}

export class MachineDoor {
  private readonly screens = new Set<MachineScreen>();

  constructor(
    private readonly machines: Machines,
    private readonly opts: DoorOptions = {},
  ) {}

  /** A screen for computer `id` said hello with this daemon's token. */
  open(id: string, ws: WebSocket, hello: Hello): void {
    const record = this.machines.book.get(id);
    if (!record || !this.machines.drives(record)) return ws.close(4404, 'That computer isn’t one of yours here');
    const screen = new MachineScreen(this.machines, id, ws, hello, this.opts, () => this.screens.delete(screen));
    this.screens.add(screen);
    screen.fromCache();
    screen.connect();
  }

  /**
   * A call of this app's own on computer `id`, over the link a screen of yours has open to it (the
   * frames are end-to-end encrypted like the screen's). None open: it fails with why.
   */
  call(id: string, method: string, args: readonly unknown[]): Promise<unknown> {
    const screen = [...this.screens].find((s) => s.machineId === id && s.live);
    if (!screen) return Promise.reject(new Error(`${this.machines.book.get(id)?.name ?? 'That computer'} isn’t connected right now`));
    return screen.call(method, args);
  }

  /**
   * A call of this app's own on computer `id`: over a screen's link when one is up, else over a link
   * of its own for this one call (BLG-1531: Set Up SSH from Settings, with no page of it open).
   */
  async callAnyway(id: string, method: string, args: readonly unknown[], version: string): Promise<unknown> {
    if ([...this.screens].some((s) => s.machineId === id && s.live)) return this.call(id, method, args);
    const record = this.machines.book.get(id);
    if (!record || !this.machines.drives(record)) throw new Error('That isn’t one of your computers');
    const link = await this.machines.openLink(record);
    const name = record.name;
    return new Promise((resolve, reject) => {
      const finish = (settle: () => void): void => {
        clearTimeout(timer);
        link.close(1000);
        settle();
      };
      const timer = setTimeout(() => finish(() => reject(new Error(`${name} didn’t answer in time`))), OWN_CALL_MS);
      timer.unref();
      link.once('close', () => finish(() => reject(new Error(`${name} closed the link`))));
      link.on('message', (text) => {
        let frame: DaemonFrame;
        try {
          frame = parseDaemonFrame(text);
        } catch {
          return;
        }
        if (frame.t === 'welcome') link.send(encodeFrame({ t: 'call', id: `${OWN_CALL}once`, method, args: [...args] }));
        else if (frame.t === 'bye') finish(() => reject(new Error(frame.reason)));
        else if (frame.t === 'result' && frame.id === `${OWN_CALL}once`) finish(() => (frame.ok ? resolve(frame.value) : reject(new Error(frame.error ?? 'failed'))));
      });
      link.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'mac', version, caps: [] }));
    });
  }

  /** Send what waits for computer `id` now, when a screen of yours has its link up (else at its next welcome). */
  flush(id: string): void {
    [...this.screens].find((s) => s.machineId === id && s.live)?.sendWaiting();
  }

  /** The computers a screen of this app drives right now (link up). */
  live(): string[] {
    return [...new Set([...this.screens].filter((s) => s.live).map((s) => s.machineId))];
  }

  /** Screens open on computers right now (tests, and how many links run). */
  get size(): number {
    return this.screens.size;
  }

  closeAll(reason: string): void {
    for (const s of [...this.screens]) s.end(1001, reason);
  }
}

class MachineScreen {
  private link?: MessageSocket;
  private attempt = 0;
  private closed = false;
  private welcomed = false;
  private timer?: NodeJS.Timeout;
  /** What to say again after a reconnect: the terminals it shows, where its attention is. */
  /** Terminals the screen shows → whether it asked for flow control (BLG-963), to attach again the same way. */
  private readonly terms = new Map<string, boolean>();
  private attention?: string;
  /** Calls sent and not yet answered. */
  private readonly inflight = new Map<string, CallFrame>();
  /** Reads a drop cut off, sent again at the next welcome, or failed when none comes in time. */
  private again: CallFrame[] = [];
  /** The same, of this app's own calls: their ids (each keeps its own time limit). */
  private readonly againOwn = new Set<string>();
  private againTimer?: NodeJS.Timeout;
  /** files.readRange calls sent, by id: what to keep their answer as. */
  private readonly ranges = new Map<string, RangeAsk>();
  /** The screen's ping ids sent on this link, oldest first (BLG-1467): one link loses no frames, so its pongs come in order, id or not. */
  private readonly pings: string[] = [];
  /** This app's own calls (call()), by id. */
  private readonly own = new Map<string, { frame: CallFrame; resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private ownSeq = 0;
  /** A message waiting to be sent with its projects: every call after it (a Stop too) goes after it, in order. */
  private saying?: Promise<void>;
  /** Words sent to a factory that start a chat there, by call id: whose chat they are is known from the answer. */
  private readonly starting = new Map<string, string>();

  constructor(
    private readonly machines: Machines,
    readonly machineId: string,
    private readonly ws: WebSocket,
    private readonly hello: Hello,
    private readonly opts: DoorOptions,
    private readonly gone: () => void,
  ) {
    ws.on('message', (raw, isBinary) => {
      if (!isBinary) this.fromScreen(raw.toString());
    });
    ws.once('close', () => this.end());
    ws.on('error', () => undefined);
  }

  /**
   * Its last state kept here, if any, as the screen's welcome now: it draws at once (after this
   * Mac's Beluga restarted too, or with the computer offline), and the computer's own welcome comes
   * as a fresh snapshot once the link is up.
   */
  fromCache(): void {
    const kept = this.opts.states?.get(this.machineId);
    if (!kept || this.welcomed) return;
    this.welcomed = true;
    this.toScreen(encodeFrame({ t: 'welcome', clientId: `kept:${this.machineId}`, version: kept.version, ipc: IPC_VERSION, snapshot: kept.snapshot, seq: kept.seq, clients: 1 }));
  }

  private get factory(): boolean {
    return this.machines.book.get(this.machineId)?.kind === 'factory';
  }

  private get name(): string {
    return this.machines.book.get(this.machineId)?.name ?? 'That computer';
  }

  connect(): void {
    if (this.closed) return;
    const record = this.machines.book.get(this.machineId);
    if (!record || !this.machines.drives(record)) return this.end(4010, `${this.name} is no longer one of your computers`);
    this.machines.openLink(record).then(
      (socket) => {
        if (this.closed) return socket.close(1000);
        this.link = socket;
        socket.on('message', (text) => this.fromComputer(text));
        socket.once('close', (code) => this.dropped(socket, code));
        const hello: ClientFrame = { ...this.hello, token: LINK_TOKEN, caps: [...this.hello.caps.filter((c) => COMPUTER_CAPS.includes(c)), ...(this.factory && this.opts.offerEnv ? (['offerEnv'] as const) : [])] };
        socket.send(encodeFrame(hello));
      },
      (err: unknown) => {
        this.opts.log?.(`machines: couldn't reach ${this.name}: ${err instanceof Error ? err.message : String(err)}${dialWhy(err)}`);
        this.retry();
      },
    );
  }

  private fromComputer(text: string): void {
    let frame: DaemonFrame;
    try {
      frame = parseDaemonFrame(text);
    } catch {
      return;
    }
    if (frame.t === 'welcome' || frame.t === 'snapshot') this.opts.states?.reset(this.machineId, frame.snapshot, frame.seq, frame.t === 'welcome' ? frame.version : undefined);
    else if (frame.t === 'action') this.opts.states?.apply(this.machineId, frame.seq, frame.action);
    if (frame.t === 'welcome') {
      this.attempt = 0;
      this.sendAgain();
      // What waited for it goes now, in order (BLG-1333).
      queueMicrotask(() => this.sendWaiting());
      if (!this.welcomed) {
        this.welcomed = true;
        return this.toScreen(text);
      }
      // Back after a drop: the state as it is now, then what it showed.
      this.toScreen(encodeFrame({ t: 'snapshot', snapshot: frame.snapshot, seq: frame.seq }));
      for (const [term, flow] of this.terms) this.link?.send(encodeFrame({ t: 'term_attach', term, ...(flow ? { flow } : {}) }));
      if (this.attention) this.link?.send(this.attention);
      return;
    }
    if (frame.t === 'pong' && this.pings.length) {
      this.toScreen(encodeFrame({ t: 'pong', id: this.pings.shift() }));
      return;
    }
    if (frame.t === 'result') {
      this.noteMade(frame.id, frame.ok ? frame.value : undefined);
      const own = this.own.get(frame.id);
      if (own) {
        this.own.delete(frame.id);
        clearTimeout(own.timer);
        if (frame.ok) own.resolve(frame.value);
        else own.reject(new Error(frame.error ?? 'It failed'));
        return;
      }
      const method = this.inflight.get(frame.id)?.method;
      this.inflight.delete(frame.id);
      const range = this.ranges.get(frame.id);
      this.ranges.delete(frame.id);
      if (range && frame.ok && frame.value) this.opts.files?.put(this.machineId, range, frame.value as TextRange);
      if (frame.ok && method && MAKES_WORKTREE.has(method) && typeof frame.value === 'string' && !this.factory) this.opts.onWorktree?.(this.machineId, frame.value);
    }
    if (frame.t === 'cap_call' && frame.cap === 'offerEnv' && this.factory && this.opts.offerEnv) return void this.answerEnv(frame.id, frame.args, this.opts.offerEnv);
    if (frame.t === 'cap_call' && !(COMPUTER_CAPS.includes(frame.cap) && (frame.cap !== 'openExternal' || webUrl(frame.args[0])))) {
      const error = frame.cap === 'openExternal' ? 'Your app opens only web pages (http or https) for a computer' : `Your app doesn’t ${frame.cap} for a computer`;
      this.link?.send(encodeFrame({ t: 'cap_result', id: frame.id, ok: false, error }));
      return;
    }
    this.toScreen(text);
  }

  private async answerEnv(id: string, args: readonly unknown[], offer: NonNullable<DoorOptions['offerEnv']>): Promise<void> {
    const link = this.link;
    const [workspaceId, wait] = args;
    const answer = async (): Promise<ClientFrame> => {
      try {
        if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 200) throw new Error('Not a worktree');
        return { t: 'cap_result', id, ok: true, value: await offer(this.machineId, workspaceId, wait === true) };
      } catch (err) {
        return { t: 'cap_result', id, ok: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 500) };
      }
    };
    const frame = await answer();
    if (link?.isOpen) link.send(encodeFrame(frame));
  }

  private fromScreen(text: string): void {
    const frame = parseClientFrame(text);
    if (!frame || frame.t === 'hello') return;
    if (frame.t === 'call' && frame.method === 'files.readRange' && this.opts.files) {
      void this.readRange(frame, text, this.opts.files);
      return;
    }
    if (frame.t === 'call') this.noteStop(frame.method, frame.args);
    if (frame.t === 'call' && this.say(frame, text)) return;
    this.pass(frame, text);
  }

  /** Words for an agent there that tag a project here (to a factory: sent with its address, so it can get it) or a place. False: as usual. */
  private say(frame: CallFrame, text: string): boolean {
    const at = SAYS[frame.method];
    const words = at && frame.args[at[0]];
    const found = this.factory && typeof words === 'string' ? this.opts.mentioned?.(words) : undefined;
    const places = typeof words === 'string' ? (this.opts.places?.(words, this.machineId) ?? []) : [];
    if (!found && !places.length && !this.saying) return false;
    const turn: Promise<void> = Promise.all([found?.catch(() => []), this.saying]).then(([bring]) => {
      if (this.saying === turn) this.saying = undefined;
      const next = bring?.length || places.length ? withExtras(frame, { ...(bring?.length ? { bring } : {}), ...(places.length ? { places } : {}) }) : frame;
      this.pass(next, next === frame ? text : encodeFrame(next));
    });
    this.saying = turn;
    return true;
  }

  /**
   * A piece of a file (BLG-791): one fetched moments ago answers a `cache` read here, without the
   * round trip, and any kept one answers while the computer can't be reached (marked stale). Else it
   * goes on, and what comes back is kept.
   */
  private async readRange(frame: CallFrame, text: string, files: FileCache): Promise<void> {
    const ask = rangeAsk(frame.args);
    if (ask && !frame.id.startsWith(OWN_CALL)) {
      const hit = await files.get(this.machineId, ask.key).catch(() => undefined);
      const live = this.live;
      const now = this.opts.now?.() ?? Date.now();
      if (hit && (!live || (ask.cache && now - hit.at <= FRESH_MS))) {
        this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: true, value: live ? hit.value : { ...hit.value, stale: true } }));
        return;
      }
      if (live) this.ranges.set(frame.id, ask);
    }
    this.pass(frame, text);
  }

  private pass(frame: ScreenFrame, text: string): void {
    if (frame.t === 'term_attach') this.terms.set(frame.term, frame.flow === true);
    if (frame.t === 'term_detach') this.terms.delete(frame.term);
    if (frame.t === 'attention') this.attention = text;
    const link = this.link;
    if (!link?.isOpen || !this.welcomed) {
      if (frame.t === 'call' && this.opts.outbox && WAITS.has(frame.method) && !frame.id.startsWith(OWN_CALL)) return this.wait(frame, this.opts.outbox);
      if (frame.t === 'call' && !this.later(frame)) this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: false, error: `${this.name} can’t be reached right now; Beluga keeps trying` }));
      return;
    }
    if (frame.t === 'ping') {
      if (!frame.id) return link.send(text);
      this.pings.push(frame.id);
      // Without its id: a computer on an older Beluga answers a bare pong, and this door adds the id back.
      return link.send(encodeFrame({ t: 'ping' }));
    }
    if (frame.t === 'call') {
      // A screen's id can't pass for one of this app's own.
      if (frame.id.startsWith(OWN_CALL)) return this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: false, error: 'That call id is taken' }));
      this.inflight.set(frame.id, frame);
      this.noteSaid(frame.id, frame.method, frame.args);
    }
    link.send(text);
    if (frame.t === 'call') this.offered(frame.method, frame.args);
  }

  private offered(method: string, args: readonly unknown[]): void {
    const offers = offersIn(method, args);
    if (offers.length) this.opts.offered?.(this.machineId, offers);
  }

  /** What waited tags projects or places: they're looked at again now, as an offer is good for a short time and a place's state changes. */
  private async asNow(method: string, args: readonly unknown[]): Promise<readonly unknown[]> {
    const at = SAYS[method];
    const words = at && args[at[0]];
    if (typeof words !== 'string') return args;
    const bring = this.machines.book.get(this.machineId)?.kind === 'factory' ? await this.opts.mentioned?.(words)?.catch(() => []) : undefined;
    const places = this.opts.places?.(words, this.machineId) ?? [];
    if (!bring?.length && !places.length) return args;
    return withExtras({ t: 'call', id: '', method, args: [...args] } as CallFrame, { ...(bring?.length ? { bring } : {}), ...(places.length ? { places } : {}) }).args;
  }

  /** Your Stop on a factory, as you press it: it counts here also while the link is down (BLG-1701). */
  private noteStop(method: string, args: readonly unknown[]): void {
    if (this.machines.book.get(this.machineId)?.kind !== 'factory') return;
    if (method === 'host.stopRun' && typeof args[0] === 'string') this.opts.onStopped?.(this.machineId, args[0]);
    if (method === 'session.stopAgent') this.opts.onStopped?.(this.machineId);
  }

  /** What you say to a factory's agents from here, as it leaves (BLG-1701). */
  private noteSaid(id: string, method: string, args: readonly unknown[]): void {
    if (this.machines.book.get(this.machineId)?.kind !== 'factory') return;
    const at = SAYS[method];
    const words = at && args[at[0]];
    if (typeof words !== 'string') return;
    if (method !== 'session.submit') return void this.starting.set(id, words);
    const chat = (args[at![1]] as { channel?: unknown } | null | undefined)?.channel;
    if (typeof chat === 'string') this.opts.onSaid?.(this.machineId, chat, words);
  }

  private noteMade(id: string, value: unknown): void {
    const words = this.starting.get(id);
    this.starting.delete(id);
    const chat = words === undefined ? undefined : madeChat(value);
    if (chat) this.opts.onSaid?.(this.machineId, chat, words!, true);
  }

  /**
   * Settle, Archive and Delete on a factory that's away (factory-later.ts): kept here and answered as
   * done. Also one a drop cut off: asked there again, it changes nothing twice. False: not one of those.
   */
  private later(frame: CallFrame): boolean {
    const change = this.factory && !frame.id.startsWith(OWN_CALL) ? laterOf(frame.method, frame.args) : undefined;
    if (!change) return false;
    try {
      this.machines.changeLater(this.machineId, change.id, change.change);
      this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: true, value: true }));
    } catch (err) {
      this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
    return true;
  }

  /** A message while the computer is offline (BLG-1333): it waits, and the screen hears it does. */
  private wait(frame: CallFrame, outbox: MachineOutbox): void {
    try {
      const waiting = outbox.add(this.machineId, frame.method, frame.args);
      this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: true, value: { waiting } }));
    } catch (err) {
      this.toScreen(encodeFrame({ t: 'result', id: frame.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  }

  /** Send what waited for this computer, in order, while the link stays up. */
  sendWaiting(): void {
    const outbox = this.opts.outbox;
    if (!outbox || !outbox.count(this.machineId)) return;
    void outbox
      .flush(this.machineId, async (method, args) => {
        if (!this.live) return 'unreachable';
        try {
          const now = await this.asNow(method, args);
          const answer = this.call(method, now);
          this.offered(method, now);
          await answer;
          return 'sent';
        } catch {
          return this.live ? 'refused' : 'unreachable';
        }
      })
      .then((n) => n && this.opts.log?.(`machines: sent ${n} waiting message${n === 1 ? '' : 's'} to ${this.name}`));
  }

  /** The link is up and the computer said welcome. */
  get live(): boolean {
    return Boolean(this.link?.isOpen && this.welcomed);
  }

  /** One call of this app's own over the link; its answer stays here. */
  call(method: string, args: readonly unknown[]): Promise<unknown> {
    const link = this.link;
    if (!link?.isOpen || !this.welcomed) return Promise.reject(new Error(`${this.name} can’t be reached right now`));
    const id = `${OWN_CALL}${++this.ownSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.own.delete(id);
        reject(new Error(`${this.name} didn’t answer in time`));
      }, OWN_CALL_MS);
      timer.unref();
      const frame: CallFrame = { t: 'call', id, method, args: [...args] };
      this.own.set(id, { frame, resolve, reject, timer });
      this.noteSaid(id, method, args);
      link.send(encodeFrame(frame));
    });
  }

  private failOwn(error: string, which: (own: { readonly frame: CallFrame }) => boolean = () => true): void {
    for (const [id, own] of this.own) {
      if (!which(own)) continue;
      clearTimeout(own.timer);
      own.reject(new Error(error));
      this.own.delete(id);
    }
  }

  private dropped(socket: MessageSocket, code: number): void {
    if (this.link !== socket) return;
    this.link = undefined;
    this.ranges.clear();
    // Pings on the dropped link get no pong: the screen sees them wait, and they can't answer later ones.
    this.pings.length = 0;
    this.starting.clear();
    const cut = [...this.inflight.values()];
    this.inflight.clear();
    this.failOwn(mayHaveRun(this.name), (own) => !safeToRepeat(own.frame.method));
    for (const id of this.own.keys()) this.againOwn.add(id);
    this.again.push(...cut.filter((f) => safeToRepeat(f.method)));
    for (const f of cut) if (!safeToRepeat(f.method) && !this.later(f)) this.toScreen(encodeFrame({ t: 'result', id: f.id, ok: false, error: mayHaveRun(this.name) }));
    if (this.closed) return;
    if (this.again.length && !this.againTimer) {
      this.againTimer = setTimeout(() => this.dropAgain(), AGAIN_MS);
      this.againTimer.unref();
    }
    if (FINAL.has(code)) return this.end(code, code === 4010 ? `${this.name} forgot this app, or this app forgot it` : code === 4004 ? `${this.name} speaks another version of Beluga` : `${this.name} turned this app away`);
    this.retry();
  }

  /** The reads a drop cut off, on the new link. */
  private sendAgain(): void {
    clearTimeout(this.againTimer);
    this.againTimer = undefined;
    for (const f of this.again.splice(0)) {
      this.inflight.set(f.id, f);
      this.link?.send(encodeFrame(f));
    }
    for (const id of this.againOwn) {
      const own = this.own.get(id);
      if (own) this.link?.send(encodeFrame(own.frame));
    }
    this.againOwn.clear();
  }

  /** The link didn't come back in time: they did nothing there, so asking again is fine. */
  private dropAgain(): void {
    this.againTimer = undefined;
    for (const f of this.again.splice(0)) this.toScreen(encodeFrame({ t: 'result', id: f.id, ok: false, error: `${this.name} can’t be reached right now; Beluga keeps trying` }));
  }

  private retry(): void {
    if (this.closed) return;
    const wait = this.opts.backoffMs ?? BACKOFF_MS;
    const ms = wait[Math.min(this.attempt, wait.length - 1)]!;
    this.attempt += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), ms);
    this.timer.unref();
  }

  private toScreen(text: string): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(text);
  }

  /** The screen closed (or must): the link goes too. */
  end(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.againTimer);
    this.failOwn(`${this.name} closed`);
    const link = this.link;
    const close = (): void => {
      link?.close(1000);
      this.link = undefined;
    };
    // A message still being put together goes first: the screen closing doesn't lose it.
    if (this.saying) void this.saying.then(close, close);
    else close();
    if (code !== undefined && this.ws.readyState === this.ws.OPEN) this.ws.close(code, reason?.slice(0, 120));
    this.gone();
  }
}

