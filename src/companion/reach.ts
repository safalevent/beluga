import os from 'node:os';
import type DHT from 'hyperdht';
import type { KeyPair } from 'hyperdht';
import { openTunnel, waitUntilReachable } from '../net/tunnel.js';
import type { RelayRecord } from './protocol.js';
import { RelayServer } from './relay.js';

/**
 * How phones find this Mac when a direct connection can't be made (docs/companion.md, "Any
 * network"): the relay server (relay.ts) behind a Cloudflare quick tunnel, and the Mac's signed
 * record on the DHT naming the tunnel's current URL (it changes whenever cloudflared restarts).
 * Runs only while the companion host does (a phone paired, or a pairing open).
 *
 * The record also names this Mac's private IPv4 addresses and its LAN port (1.68), so a phone on
 * the same network dials them directly (dial.ts, the LAN way). The Mac changes networks often:
 * the addresses are checked every few seconds and the record is put again when they change.
 */

/** Makes the relay public: cloudflared's quick tunnel, none, or (tests) a function. */
export type RelayTunnel = 'cloudflared' | 'off' | ((localPort: number) => Promise<{ url: string; close(): void }>);

/** How often the DHT record is put again (records fade from the DHT after a while). */
const REPUBLISH_MS = 10 * 60_000;
/** A tunnel that died is opened again after this long (one whose name Cloudflare dropped: at once, it's known dead). */
const RETRY_MS = 30_000;
const RETRY_DEAD_MS = 2_000;
/** How often the private addresses are checked (a new Wi-Fi, a hotspot). */
const LAN_CHECK_MS = 5_000;
/** At most this many addresses in the record (its size is capped on the DHT). */
const LAN_MAX = 4;
/** RFC 1918: the addresses a phone on the same network can dial. */
const PRIVATE_V4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/** How the relay is, for Settings › Phone: ready (its URL answers), starting (or restarting), off (not used here). */
export type RelayState = 'ready' | 'starting' | 'off';

export interface ReachOptions {
  readonly tunnel: RelayTunnel;
  /** The relay's URL changed (it's in pairing links and welcomes). */
  readonly onChange: () => void;
  readonly log?: (line: string) => void;
  /** The phones this key's record names (its link keys' first 16 hex), or undefined: none named (a pairing's key). */
  readonly phones?: (publicKey: Buffer) => readonly string[] | undefined;
  /** The LAN way: off (the default), on (this Mac's private IPv4 addresses), or the addresses to name (tests: loopback, bound there too). */
  readonly lan?: boolean | (() => readonly string[]);
}

export class Reach {
  readonly server: RelayServer;
  private url?: string;
  private tunnel?: { close(): void };
  private running = false;
  private retry?: NodeJS.Timeout;
  private republish?: NodeJS.Timeout;
  private publishing?: { node: DHT; keyPairs: () => readonly KeyPair[] };
  private seq = 0;
  private lanCheck?: NodeJS.Timeout;
  /** The LAN addresses the last record named (`host:port`). */
  private lanNamed: readonly string[] = [];

  constructor(private readonly opts: ReachOptions) {
    this.server = new RelayServer(opts.log);
  }

  /** The relay's base URL (`wss://….trycloudflare.com/companion`), once its tunnel answers. */
  relayUrl(): string | undefined {
    return this.url;
  }

  state(): RelayState {
    if (this.opts.tunnel === 'off') return 'off';
    if (!this.running) return 'off';
    return this.url ? 'ready' : 'starting';
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.opts.onChange();
    await this.server.listen();
    await this.startLan();
    void this.openTunnel();
  }

  /** The private addresses with the LAN port, as the record names them (`host:port`). */
  lanAddresses(): readonly string[] {
    const port = this.server.lanPort;
    const lan = this.opts.lan;
    if (!port || !lan) return [];
    const hosts = typeof lan === 'function' ? lan() : privateV4();
    return hosts.slice(0, LAN_MAX).map((h) => `${h}:${port}`);
  }

  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.retry);
    clearInterval(this.republish);
    clearInterval(this.lanCheck);
    this.publishing = undefined;
    this.tunnel?.close();
    this.tunnel = undefined;
    const had = this.url;
    this.url = undefined;
    await this.server.close();
    if (had) this.opts.onChange();
  }

  /** Keep the record of where this Mac's relay is on the DHT, under each of these key pairs. */
  publishOn(node: DHT, keyPairs: () => readonly KeyPair[]): void {
    this.publishing = { node, keyPairs };
    clearInterval(this.republish);
    this.republish = setInterval(() => void this.publish(), REPUBLISH_MS);
    this.republish.unref();
    void this.publish();
  }

  /** Put the record now (the relay changed, a pairing opened). */
  async publish(): Promise<void> {
    const p = this.publishing;
    if (!p || !this.running) return;
    this.lanNamed = this.lanAddresses();
    const record: RelayRecord = { v: 1, at: Date.now(), ...(this.url ? { relay: this.url } : {}), ...(this.lanNamed.length ? { lan: [...this.lanNamed] } : {}) };
    // Each put must outnumber the last one stored: seconds since the epoch, and never the same twice
    // (a put in the same second as the last would be refused, and the older record would stay).
    const seq = Math.max(Math.floor(Date.now() / 1000), this.seq + 1);
    this.seq = seq;
    const valueFor = (kp: KeyPair): Buffer => {
      const phones = this.opts.phones?.(kp.publicKey);
      return Buffer.from(JSON.stringify(phones ? { ...record, phones: phones.slice(0, 8) } : record));
    };
    await Promise.all(p.keyPairs().map((kp) => p.node.mutablePut(kp, valueFor(kp), { seq }).catch((err: unknown) => this.opts.log?.(`companion: relay record not stored: ${String(err)}`))));
  }

  /** The LAN port (on loopback when tests name the addresses), and the check that puts the record again when the addresses change. */
  private async startLan(): Promise<void> {
    const lan = this.opts.lan;
    if (!lan) return;
    try {
      await this.server.listenLan(typeof lan === 'function' ? '127.0.0.1' : '0.0.0.0');
    } catch (err) {
      return this.opts.log?.(`companion: no LAN port: ${err instanceof Error ? err.message : String(err)}`);
    }
    clearInterval(this.lanCheck);
    this.lanCheck = setInterval(() => {
      if (this.lanAddresses().join() !== this.lanNamed.join()) void this.publish();
    }, LAN_CHECK_MS);
    this.lanCheck.unref();
  }

  private async openTunnel(): Promise<void> {
    const kind = this.opts.tunnel;
    if (kind === 'off' || !this.running) return;
    try {
      let url: string;
      if (typeof kind === 'function') {
        const t = await kind(this.server.localPort);
        this.tunnel = t;
        url = t.url;
      } else {
        const t = await openTunnel('cloudflared', this.server.localPort, {
          onDied: (reason) => {
            this.opts.log?.(`companion: relay tunnel stopped: ${reason}`);
            this.lost(/stopped answering/.test(reason) ? RETRY_DEAD_MS : RETRY_MS);
          },
        });
        if (!t) return;
        this.tunnel = t;
        // A fresh quick-tunnel name takes a moment to resolve: hand it out once it answers.
        if (!(await waitUntilReachable(t.publicUrl, 90_000))) throw new Error('the tunnel never answered');
        url = `${t.publicUrl.replace(/^http/, 'ws')}/companion`;
      }
      if (!this.running) return this.tunnel?.close();
      this.url = url;
      this.opts.onChange();
      void this.publish();
    } catch (err) {
      this.opts.log?.(`companion: no relay: ${err instanceof Error ? err.message : String(err)}`);
      this.lost();
    }
  }

  private lost(after = RETRY_MS): void {
    this.tunnel?.close();
    this.tunnel = undefined;
    if (this.url) {
      this.url = undefined;
      this.opts.onChange();
      void this.publish();
    }
    if (!this.running) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.openTunnel(), after);
    this.retry.unref();
  }
}

/** This Mac's private IPv4 addresses now (Wi-Fi, Ethernet, a phone's hotspot), never loopback. */
function privateV4(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && PRIVATE_V4.test(a.address)) out.push(a.address);
  return [...new Set(out)];
}
