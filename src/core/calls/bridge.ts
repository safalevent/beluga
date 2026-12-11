import { type Socket, createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

/**
 * The call's last path: through the friends' link itself (BLG-1237). When two computers can't
 * reach each other directly (Cloudflare WARP, school or office Wi-Fi, a strict NAT) and there's no
 * TURN relay, the daemons that already talk (call setup goes between them) carry the line's
 * packets. Nothing to set up: if you can see a friend online, you can hear them.
 *
 * How: for each person in your call, this daemon opens a UDP socket on 127.0.0.1 and the window
 * gets it as one more remote candidate for that person's line, at the lowest priority, so ICE uses
 * it only when no direct (or relayed) path works. What the window sends to it goes to their daemon
 * in `pkt` call frames; their daemon hands it to their window from its own socket. The packets are
 * WebRTC's (STUN checks, DTLS, SRTP), encrypted end to end: the daemons only pass them on.
 *
 * A window may send from several of its own sockets (one per network interface). A STUN answer goes
 * back to the socket that asked (by its transaction id); everything else goes to the socket the
 * media comes from, or the last one heard from before media starts.
 */

/** Most bytes of one packet (WebRTC keeps under the path's MTU, about 1,200). */
export const PACKET_MAX = 1_500;
/** A line nothing went through for this long is closed (its call ended, or the window went away). */
export const IDLE_MS = 60_000;
/** Packets wait no longer than this much in the link's queue: past it they're dropped, as UDP would, and WebRTC sends less. */
export const BACKLOG_MAX = 256 * 1024;
/** STUN asks remembered per line, to send each answer back to the socket that asked. */
const ASKS_KEPT = 256;
const STUN_COOKIE = 0x2112a442;

export interface Endpoint {
  readonly address: string;
  readonly port: number;
}

export type StunClass = 'request' | 'indication' | 'success' | 'error';

/** A STUN message's class and transaction id (RFC 5389), or undefined when it's DTLS or media. */
export function stunOf(packet: Uint8Array): { readonly cls: StunClass; readonly txid: string } | undefined {
  if (packet.length < 20 || (packet[0]! & 0xc0) !== 0) return undefined;
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  if (view.getUint32(4) !== STUN_COOKIE) return undefined;
  const type = view.getUint16(0);
  const c = ((type >> 7) & 0x2) | ((type >> 4) & 0x1);
  const cls: StunClass = c === 0 ? 'request' : c === 1 ? 'indication' : c === 2 ? 'success' : 'error';
  return { cls, txid: Buffer.from(packet.subarray(8, 20)).toString('hex') };
}

/**
 * Where a line's packets go back in the window: the socket a STUN answer is for, the socket the
 * media comes from, else the last one heard from.
 */
export class Sources {
  private readonly asks = new Map<string, Endpoint>();
  private media: Endpoint | undefined;
  private last: Endpoint | undefined;

  /** A packet the window sent, from `from`. */
  heard(packet: Uint8Array, from: Endpoint): void {
    const stun = stunOf(packet);
    if (stun?.cls === 'request') {
      this.asks.set(stun.txid, from);
      if (this.asks.size > ASKS_KEPT) this.asks.delete(this.asks.keys().next().value!);
    } else if (!stun) this.media = from;
    this.last = from;
  }

  /** Where a packet from the other side goes; undefined while the window hasn't sent anything yet. */
  target(packet: Uint8Array): Endpoint | undefined {
    const stun = stunOf(packet);
    if (stun && (stun.cls === 'success' || stun.cls === 'error')) {
      const asker = this.asks.get(stun.txid);
      if (asker) {
        this.asks.delete(stun.txid);
        return asker;
      }
    }
    return this.media ?? this.last;
  }
}

export interface BridgeDeps {
  /** Send one packet of a call's line to that person's daemon; false when they're not linked. */
  readonly send: (call: string, peerId: string, packet: Buffer) => boolean;
  /** Bytes waiting to go to that person on the link now (0 when unknown). */
  readonly backlog?: (peerId: string) => number;
  readonly now?: () => number;
  /** Sockets for tests. */
  readonly socket?: () => Socket;
}

interface Line {
  readonly call: string;
  readonly peerId: string;
  readonly socket: Socket;
  readonly sources: Sources;
  readonly port: Promise<number>;
  used: number;
}

const keyOf = (call: string, peerId: string): string => `${call}\n${peerId}`;

export class CallBridge {
  private readonly lines = new Map<string, Line>();

  constructor(private readonly deps: BridgeDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The port on 127.0.0.1 the window sends this person's packets to (one socket per person, per call). */
  open(call: string, peerId: string): Promise<number> {
    const key = keyOf(call, peerId);
    const had = this.lines.get(key);
    if (had) {
      had.used = this.now();
      return had.port;
    }
    const socket = this.deps.socket?.() ?? createSocket('udp4');
    const sources = new Sources();
    const port = new Promise<number>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(0, '127.0.0.1', () => {
        socket.off('error', reject);
        resolve(socket.address().port);
      });
    });
    const line: Line = { call, peerId, socket, sources, port, used: this.now() };
    socket.on('message', (packet, from) => {
      // Only the window, on this computer, sends here.
      if (packet.length > PACKET_MAX || !isLocal(from.address, this.now())) return;
      line.used = this.now();
      line.sources.heard(packet, from);
      if ((this.deps.backlog?.(peerId) ?? 0) > BACKLOG_MAX) return;
      this.deps.send(call, peerId, packet);
    });
    socket.on('error', () => this.close(call, peerId));
    this.lines.set(key, line);
    port.catch(() => this.close(call, peerId));
    return port;
  }

  /** A packet from their daemon, for your window's line to them. */
  deliver(call: string, peerId: string, packet: Buffer): void {
    const line = this.lines.get(keyOf(call, peerId));
    if (!line || packet.length > PACKET_MAX) return;
    const to = line.sources.target(packet);
    if (!to) return;
    line.used = this.now();
    line.socket.send(packet, to.port, to.address);
  }

  /** Close every line but these (`call\npeerId`, keyOf), and any nothing went through for IDLE_MS. */
  keepOnly(wanted: ReadonlySet<string>): void {
    const now = this.now();
    for (const [key, line] of this.lines) if (!wanted.has(key) || now - line.used > IDLE_MS) this.close(line.call, line.peerId);
  }

  close(call: string, peerId: string): void {
    const key = keyOf(call, peerId);
    const line = this.lines.get(key);
    if (!line) return;
    this.lines.delete(key);
    try {
      line.socket.close();
    } catch {
      // Already closed.
    }
  }

  closeAll(): void {
    for (const line of [...this.lines.values()]) this.close(line.call, line.peerId);
  }

  get size(): number {
    return this.lines.size;
  }
}

export { keyOf as bridgeKey };

/**
 * From this computer: macOS gives a packet to 127.0.0.1 a loopback source, while Windows may keep
 * the address of the interface the window's socket is bound to. Anything else is dropped.
 */
function isLocal(address: string, now: number): boolean {
  if (address.startsWith('127.') || address === '::1' || address === '::ffff:127.0.0.1') return true;
  if (now - mine.at > LOCAL_TTL_MS) {
    const all = Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((a) => a.address));
    mine = { at: now, addresses: new Set(all) };
  }
  return mine.addresses.has(address);
}

const LOCAL_TTL_MS = 5_000;
let mine: { at: number; addresses: ReadonlySet<string> } = { at: -Infinity, addresses: new Set() };
