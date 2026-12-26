import NoiseSecretStream from '@hyperswarm/secret-stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeshLink } from '../../src/net/mesh/link.js';
import { Tunnels, type TunnelOptions } from '../../src/net/mesh/tunnel.js';
import type { LinkMessage } from '../../src/net/mesh/wire.js';

const ACCOUNT = 'aa'.repeat(32);
const LAPTOP = 'b1'.repeat(32);
const DESKTOP = 'b2'.repeat(32);
const FORGOTTEN = 'b3'.repeat(32);

const fakeLink = (peerId: string, address: string): { link: MeshLink; sent: LinkMessage[] } => {
  const sent: LinkMessage[] = [];
  return { sent, link: { key: `n:${address}`, peerId, address, isOpen: true, send: (m: LinkMessage) => sent.push(m) } as unknown as MeshLink };
};

let tunnels: Tunnels | undefined;
afterEach(() => tunnels?.close());

describe('relaying to a friend with two computers (#1012)', () => {
  const setup = () => {
    const eve = fakeLink('eve', 'e1'.repeat(32));
    const laptop = fakeLink('fay', LAPTOP);
    const desktop = fakeLink('fay', DESKTOP);
    const all = [eve, laptop, desktop].map((f) => f.link);
    const keyPair = { publicKey: Buffer.alloc(32), secretKey: Buffer.alloc(64) };
    tunnels = new Tunnels({
      NoiseStream: NoiseSecretStream,
      keyPair,
      relay: true,
      maxBytes: 1024,
      timeoutMs: 1_000,
      linkByKey: (key) => all.find((l) => l.key === key),
      linkTo: (peerId, address) => all.find((l) => l.peerId === peerId && l.address === address),
      doorLinks: (peerId, address) => (address === ACCOUNT ? all.filter((l) => l.peerId === peerId) : []),
      linkOf: (peerId) => all.find((l) => l.peerId === peerId),
      whoIs: () => undefined,
      adopt: () => false,
    } satisfies TunnelOptions);
    const ask = (tid: number, a: string): void => void tunnels!.handle(eve.link, { t: 'tun_open', tid, to: 'fay', a });
    return { eve, laptop, desktop, ask };
  };

  it('tries each computer in turn for the account address, and passes that address on', () => {
    const { eve, laptop, desktop, ask } = setup();
    ask(1, ACCOUNT);
    expect(laptop.sent).toMatchObject([{ t: 'tun_in', from: 'eve', a: ACCOUNT }]);
    // The laptop doesn't keep the account address open: it refuses, and eve hears so.
    const { tid } = laptop.sent[0] as { tid: number };
    tunnels!.handle(laptop.link, { t: 'tun_close', tid, o: false, reason: 'unknown' });
    expect(eve.sent).toMatchObject([{ t: 'tun_close', tid: 1 }]);
    ask(2, ACCOUNT);
    expect(desktop.sent).toMatchObject([{ t: 'tun_in', from: 'eve', a: ACCOUNT }]);
    ask(3, ACCOUNT);
    expect(laptop.sent).toHaveLength(2);
  });

  it('refuses a computer it has no link to, instead of trying another one', () => {
    const { eve, laptop, desktop, ask } = setup();
    ask(1, FORGOTTEN);
    expect(eve.sent).toMatchObject([{ t: 'tun_close', tid: 1, reason: 'not linked' }]);
    expect([...laptop.sent, ...desktop.sent]).toEqual([]);
  });
});
