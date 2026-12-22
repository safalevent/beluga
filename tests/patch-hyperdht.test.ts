import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { MARKER, patchConnect, patchNat } from '../scripts/patch-hyperdht.mjs';

const require = createRequire(import.meta.url);
const connectJs = require.resolve('hyperdht/lib/connect.js');
const natJs = require.resolve('hyperdht/lib/nat.js');

/** The patch's helper, run on its own with a fake list of our local addresses. */
function sharesLan(mine: readonly string[], theirs: readonly string[]): boolean {
  const patched = patchConnect('if (c.lan && relayed && clientAddress.host === serverAddress.host) {}')!;
  const helper = patched.slice(patched.indexOf(`function ${MARKER}`));
  const Holepuncher = { localAddresses: () => mine.map((host) => ({ host, port: 1 })) };
  const fn = new Function('require', 'Holepuncher', `${helper}\nreturn ${MARKER};`)(require, Holepuncher) as (c: unknown, p: unknown) => boolean;
  return fn({ dht: { io: { serverSocket: {} } } }, { addresses4: theirs.map((host) => ({ host, port: 2 })) });
}

describe('hyperdht hotspot patch', () => {
  it('is applied to the installed hyperdht (npm install runs it)', () => {
    expect(readFileSync(connectJs, 'utf8')).toContain(MARKER);
  });

  it('still finds its anchor in the upstream hyperdht', () => {
    const upstream = readFileSync(connectJs, 'utf8').replace(`(clientAddress.host === serverAddress.host || ${MARKER}(c, payload))`, 'clientAddress.host === serverAddress.host');
    const cut = upstream.slice(0, upstream.indexOf('\n// Beluga patch'));
    expect(patchConnect(cut)).toContain(MARKER);
  });

  it('applies once', () => {
    const once = patchConnect('if (c.lan && relayed && clientAddress.host === serverAddress.host) {}')!;
    expect(patchConnect(once)).toBe(once);
    expect(patchConnect('something else')).toBeUndefined();
  });

  it('tries the LAN when the computer is in one of our /24 subnets', () => {
    // An Android hotspot: the phone is 192.168.43.1 on it, plus its cellular address.
    expect(sharesLan(['100.71.2.9', '192.168.43.1'], ['192.168.43.120'])).toBe(true);
    // An iPhone hotspot.
    expect(sharesLan(['172.20.10.1'], ['172.20.10.3'])).toBe(true);
  });

  it('does not when nothing matches, or the match is loopback or link-local', () => {
    expect(sharesLan(['192.168.1.5'], ['192.168.0.7'])).toBe(false);
    expect(sharesLan(['169.254.3.1'], ['169.254.3.9'])).toBe(false);
    expect(sharesLan(['10.0.0.2'], ['8.8.8.8'])).toBe(false);
    expect(sharesLan(['10.0.0.2'], [])).toBe(false);
  });
});

describe('hyperdht same-network patch (BLG-1724)', () => {
  /** What a node's NAT view tells the other side once it saw one of its addresses. */
  const addressesOf = (firewalled: boolean): unknown => {
    const Nat = require('hyperdht/lib/nat.js') as new (dht: unknown, session: unknown, socket: unknown) => { addresses: unknown; add(addr: object, from: object): void };
    const nat = new Nat({ firewalled }, {}, {});
    nat.add({ host: '192.168.1.5', port: 4000 }, { host: '10.0.0.1', port: 1 });
    return nat.addresses;
  };

  it('a node without a firewall says its address, so the other side can punch it and keeps the stream', () => {
    expect(addressesOf(false)).toMatchObject([{ host: '192.168.1.5', port: 4000 }]);
    // A firewalled one still waits until it is sure.
    expect(addressesOf(true)).toBeNull();
  });

  it('finds its place in upstream, and applies once', () => {
    const installed = readFileSync(natJs, 'utf8');
    expect(patchNat(installed)).toBe(installed);
    const upstream = installed.replace(' || this.firewall === FIREWALL.OPEN', '');
    expect(patchNat(upstream)).toBe(installed);
    expect(patchNat('something else')).toBeUndefined();
  });
});
