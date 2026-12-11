import { type Socket, createSocket } from 'node:dgram';
import { afterEach, describe, expect, it } from 'vitest';
import { BACKLOG_MAX, CallBridge, Sources, stunOf } from '../src/core/calls/bridge.js';
import { type CallLinks, CallService } from '../src/core/calls/service.js';
import { MESH_FEATURES } from '../src/net/mesh/features.js';
import type { CallsView } from '../src/shared/calls.js';

/** A call's last path, through the friends' link (BLG-1237). */

const COOKIE = [0x21, 0x12, 0xa4, 0x42];

function stun(type: number, txid: number): Buffer {
  const b = Buffer.alloc(20);
  b.writeUInt16BE(type, 0);
  Buffer.from(COOKIE).copy(b, 4);
  b.writeUInt32BE(txid, 16);
  return b;
}

const ASK = 0x0001;
const ANSWER = 0x0101;
/** A DTLS record: what follows the checks. */
const dtls = (): Buffer => Buffer.from([22, 254, 253, 0, 0, 0, 0, 0, 0, 0, 0]);

const sockets: Socket[] = [];
const bridges: CallBridge[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.close();
  for (const b of bridges.splice(0)) b.closeAll();
});

/** A stand-in for a window's socket on this computer: what it got, in order. */
async function windowSocket(): Promise<{ socket: Socket; port: number; got: Buffer[] }> {
  const socket = createSocket('udp4');
  sockets.push(socket);
  const got: Buffer[] = [];
  socket.on('message', (m) => got.push(m));
  await new Promise<void>((r) => socket.bind(0, '127.0.0.1', r));
  return { socket, port: socket.address().port, got };
}

const send = (s: Socket, packet: Buffer, port: number): Promise<void> => new Promise((r) => s.send(packet, port, '127.0.0.1', () => r()));
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('STUN in a line’s packets', () => {
  it('reads a check, its answer and its id, and leaves DTLS alone', () => {
    expect(stunOf(stun(ASK, 7))).toEqual({ cls: 'request', txid: stunOf(stun(ANSWER, 7))!.txid });
    expect(stunOf(stun(ANSWER, 7))?.cls).toBe('success');
    expect(stunOf(stun(0x0111, 7))?.cls).toBe('error');
    expect(stunOf(stun(0x0011, 7))?.cls).toBe('indication');
    expect(stunOf(dtls())).toBeUndefined();
    expect(stunOf(Buffer.alloc(8))).toBeUndefined();
  });
});

describe('where a packet goes back in the window', () => {
  const a = { address: '127.0.0.1', port: 1 };
  const b = { address: '127.0.0.1', port: 2 };

  it('sends an answer to the socket that asked, and the rest to where media comes from', () => {
    const s = new Sources();
    expect(s.target(dtls())).toBeUndefined();
    s.heard(stun(ASK, 1), a);
    s.heard(stun(ASK, 2), b);
    expect(s.target(stun(ANSWER, 1))).toEqual(a);
    // Before media: the last socket heard from.
    expect(s.target(stun(ASK, 9))).toEqual(b);
    s.heard(dtls(), a);
    s.heard(stun(ASK, 3), b);
    expect(s.target(dtls())).toEqual(a);
    expect(s.target(stun(ANSWER, 3))).toEqual(b);
  });
});

describe('two daemons carry a line between their windows', () => {
  it('passes packets both ways once each window has spoken', async () => {
    const wa = await windowSocket();
    const wb = await windowSocket();
    const ours = new CallBridge({ send: (_c, _p, packet) => (theirs.deliver('c', 'me', packet), true) });
    const theirs = new CallBridge({ send: (_c, _p, packet) => (ours.deliver('c', 'bob', packet), true) });
    bridges.push(ours, theirs);
    const [pa, pb] = await Promise.all([ours.open('c', 'bob'), theirs.open('c', 'me')]);
    expect(await ours.open('c', 'bob')).toBe(pa);
    // Bob's window hasn't sent anything yet: nowhere to put it.
    await send(wa.socket, stun(ASK, 1), pa);
    await send(wb.socket, stun(ASK, 2), pb);
    await until(() => wa.got.length > 0);
    expect(stunOf(wa.got[0]!)?.txid).toBe(stunOf(stun(ASK, 2))!.txid);
    await send(wa.socket, stun(ANSWER, 2), pa);
    await until(() => wb.got.length > 0);
    expect(stunOf(wb.got[0]!)?.cls).toBe('success');
  });

  it('drops packets while the link is backed up, as UDP would', async () => {
    const wa = await windowSocket();
    const sent: Buffer[] = [];
    // Backed up for the first packet, clear for the second.
    let asked = 0;
    const b = new CallBridge({ send: (_c, _p, packet) => (sent.push(packet), true), backlog: () => (asked++ === 0 ? BACKLOG_MAX + 1 : 0) });
    bridges.push(b);
    const port = await b.open('c', 'bob');
    await send(wa.socket, dtls(), port);
    await send(wa.socket, dtls(), port);
    await until(() => asked >= 2);
    expect(sent).toHaveLength(1);
  });

  it('closes lines nobody wants any more, and idle ones', async () => {
    let now = 0;
    const b = new CallBridge({ send: () => true, now: () => now });
    bridges.push(b);
    await b.open('c', 'bob');
    await b.open('c', 'ann');
    b.keepOnly(new Set(['c\nbob']));
    expect(b.size).toBe(1);
    now += 61_000;
    b.keepOnly(new Set(['c\nbob']));
    expect(b.size).toBe(0);
  });
});

describe('the call service and its lines through the link', () => {
  const ME = 'me-peer';
  const BOB = 'bob-peer';

  function pair(bobBridges: boolean) {
    const handlers: Record<string, (from: string, p: unknown) => void> = {};
    const views: Record<string, CallsView> = {};
    const links = (self: string, other: string, theyBridge: boolean): CallLinks => ({
      peerId: self,
      conversations: () => [`dm:${other}`],
      shares: (c, p) => c === `dm:${other}` && p === other,
      peopleIn: (c) => (c === `dm:${other}` ? [other] : []),
      nameFor: (p) => p,
      sendCall: (p, payload) => (queueMicrotask(() => handlers[p]?.(self, payload)), true),
      conversationOf: (from) => `dm:${from}`,
      groupOf: () => undefined,
      bridges: () => theyBridge,
      onCall: (fn) => {
        handlers[self] = fn;
        return () => undefined;
      },
      onChange: () => () => undefined,
    });
    const host = (self: string, other: string, theyBridge: boolean) =>
      new CallService({ links: links(self, other, theyBridge), manual: true, publish: (v) => (views[self] = v), signal: () => undefined, ring: () => undefined, toast: () => undefined, client: () => 'mac-1' });
    return { me: host(ME, BOB, bobBridges), bob: host(BOB, ME, true), handlers };
  }

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  };

  it('opens a port only for someone in your call whose Beluga can take it', async () => {
    const t = pair(true);
    t.me.start(`dm:${BOB}`);
    await expect(t.me.bridgeTo(`dm:${BOB}`, BOB)).resolves.toBeNull();
    await flush();
    t.bob.join(`dm:${ME}`);
    await flush();
    const port = await t.me.bridgeTo(`dm:${BOB}`, BOB);
    expect(port).toBeGreaterThan(0);
    t.me.stop();
    t.bob.stop();

    const old = pair(false);
    old.me.start(`dm:${BOB}`);
    await flush();
    old.bob.join(`dm:${ME}`);
    await flush();
    await expect(old.me.bridgeTo(`dm:${BOB}`, BOB)).resolves.toBeNull();
    old.me.stop();
    old.bob.stop();
  });

  it('carries a window’s packet to theirs, and ignores packets from outside the call', async () => {
    const t = pair(true);
    t.me.start(`dm:${BOB}`);
    await flush();
    t.bob.join(`dm:${ME}`);
    await flush();
    const [mine, bobs] = await Promise.all([t.me.bridgeTo(`dm:${BOB}`, BOB), t.bob.bridgeTo(`dm:${ME}`, ME)]);
    const wa = await windowSocket();
    const wb = await windowSocket();
    // Bob's window speaks first: yours hasn't, so that packet has nowhere to go, but Bob's daemon now knows his window.
    await send(wb.socket, stun(ASK, 5), bobs!);
    await until(() => false);
    expect(wa.got).toHaveLength(0);
    await send(wa.socket, stun(ASK, 1), mine!);
    await until(() => wb.got.length > 0);
    await send(wb.socket, stun(ANSWER, 1), bobs!);
    await until(() => wa.got.length > 0);
    expect(stunOf(wb.got[0]!)?.cls).toBe('request');
    expect(stunOf(wa.got[0]!)?.cls).toBe('success');
    // Someone not in the call can't put packets on your line.
    const call = Object.values(t.me.list())[0]!.id;
    t.handlers[ME]?.('mallory', { k: 'pkt', call, d: dtls().toString('base64') });
    await flush();
    expect(wa.got).toHaveLength(1);
    t.me.stop();
    t.bob.stop();
  });

  it('says it carries lines, so friends’ windows add the path', () => {
    expect(MESH_FEATURES).toContain('call.bridge');
  });
});
