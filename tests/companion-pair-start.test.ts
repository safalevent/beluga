import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type DHT from 'hyperdht';
import { describe, expect, it } from 'vitest';
import { DeviceBook } from '../src/companion/devices.js';
import { DevicePairing } from '../src/companion/pair.js';
import { generateIdentity } from '../src/net/crypto.js';

/**
 * Pair a Phone… opens fast (BLG-73): the link and the code listen side by side, the QR shows as
 * soon as the link listens, and nothing waits for the code's Argon2id or the relay's tunnel.
 */

interface FakeServer {
  readonly listened: Promise<void>;
  release(): void;
  fail(err: Error): void;
  closed: boolean;
}

/** A DHT node whose servers listen only when the test says so. */
function fakeNode() {
  const servers: FakeServer[] = [];
  const node = {
    createServer() {
      let release!: () => void;
      let fail!: (err: Error) => void;
      const listened = new Promise<void>((res, rej) => ((release = res), (fail = rej)));
      const server: FakeServer & { listen(): Promise<void>; close(): Promise<void> } = {
        listened,
        release: () => release(),
        fail: (err) => fail(err),
        closed: false,
        listen: () => listened,
        close: async () => void (server.closed = true),
      };
      servers.push(server);
      return server;
    },
  };
  return { node: node as unknown as DHT, servers };
}

const waitUntil = async (ok: () => boolean, ms = 10_000): Promise<void> => {
  const until = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

function pairing(node: DHT, extra: { relayUrl?: () => string | undefined; log?: (line: string) => void } = {}) {
  const changes: number[] = [];
  const p = new DevicePairing({
    node: async () => node,
    identity: generateIdentity(),
    devices: new DeviceBook(path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-pair-')), 'devices.json')),
    address: () => 'ab',
    macName: () => 'Mac',
    onChange: () => changes.push(Date.now()),
    ...extra,
  });
  return { p, changes };
}

describe('opening a pairing', () => {
  it('a link that cannot listen fails the pairing; a code that cannot only says so', async () => {
    const { node, servers } = fakeNode();
    const { p } = pairing(node);
    const started = p.start();
    await waitUntil(() => servers.length >= 1);
    servers[0]!.fail(new Error('no network'));
    await expect(started).rejects.toThrow('no network');
    expect(p.isOpen).toBe(false);

    const lines: string[] = [];
    const second = fakeNode();
    const { p: q } = pairing(second.node, { log: (l) => lines.push(l) });
    const opening = q.start();
    await waitUntil(() => second.servers.length >= 1);
    second.servers[0]!.release();
    await opening;
    await waitUntil(() => second.servers.length === 2);
    second.servers[1]!.fail(new Error('busy'));
    await waitUntil(() => lines.length === 1);
    expect(lines[0]).toContain('the QR still works');
    expect(q.isOpen).toBe(true);
    await q.cancel();
  });
});
