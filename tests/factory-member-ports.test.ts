import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { memberServers } from '../src/factory/member-ports-rule.js';
import { Forwarder, type PortForward } from '../src/machines/forward.js';
import type { Listener, ProcFacts } from '../src/workspaces/ports.js';
import { useFactoryNet } from './factory-net.js';
import { waitFor } from './helpers.js';

/** A member's dev servers on a factory, at localhost on their own computer (BLG-1702). */

const { factoryWithTwo, cleanup } = useFactoryNet();

/** A page of 3 MB (more than one window), and an upgrade that echoes, as HMR's websocket does. */
const DEV_SERVER = `
const s = require('node:http').createServer((q, r) => r.end(q.url === '/big' ? Buffer.alloc(3 * 1024 * 1024, 1) : 'hello from ' + process.argv[2]));
s.on('upgrade', (q, sock) => { sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: echo\\r\\nConnection: Upgrade\\r\\n\\r\\n'); sock.on('data', (d) => sock.write(d)); sock.on('error', () => {}); });
s.listen(0, '127.0.0.1', () => console.log(s.address().port));
`;

async function devServer(who: string): Promise<{ dir: string; port: number }> {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), `beluga-fports-${who}-`)));
  const script = path.join(dir, 'dev-server.cjs');
  writeFileSync(script, DEV_SERVER);
  const proc = spawn(process.execPath, [script, who], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] });
  cleanup(async () => {
    const gone = new Promise((r) => proc.once('exit', r));
    proc.kill('SIGKILL');
    await gone;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, port: await new Promise<number>((r) => proc.stdout.once('data', (d: Buffer) => r(Number(String(d).trim())))) };
}

describe('a member’s dev servers on a factory', () => {
  it('open at localhost with hot reload; a teammate’s and any other port stay shut; access taken back ends them', async () => {
    const { box, alice, bob } = await factoryWithTwo();
    const [hers, his] = [await devServer('alice'), await devServer('bob')];
    const ws = (id: string, dir: string, peer: string, name: string) => ({ id, name, path: dir, askedBy: { kind: 'member', id: peer, name } });
    const [WA, WB] = ['wt-aaaaaaaa-aaa', 'wt-bbbbbbbb-bbb'];
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p', name: 'shop', root: '/nowhere', base: 'main', workspaces: [ws(WA, hers.dir, alice.identity.peerId, 'Alice'), ws(WB, his.dir, bob.identity.peerId, 'Bob')] }] as never });

    const id = bob.machines.door.live()[0]!;
    let forwards: readonly PortForward[] = [];
    const fwd = new Forwarder({
      live: () => bob.machines.door.live(),
      machineName: () => 'build-box',
      call: (m, method, args) => bob.machines.door.call(m, method, args),
      openLink: (m) => bob.machines.openLink(bob.machines.book.get(m)!),
      publish: (f) => void (forwards = f),
      pollMs: 60_000,
    });
    cleanup(() => fwd.stop());
    const look = async (until: () => boolean): Promise<void> => {
      for (let i = 0; i < 60 && !until(); i++) {
        await fwd.tick();
        if (!until()) await new Promise((r) => setTimeout(r, 250));
      }
      expect(until()).toBe(true);
    };
    await look(() => forwards.length > 0);
    // Only his own. Both ends are on this one computer, so its port is taken here: the next free one, said.
    expect(forwards).toEqual([{ machineId: id, machineName: 'build-box', workspaceId: WB, port: his.port, local: expect.any(Number), name: 'node' }]);
    const { local } = forwards[0]!;
    expect(local).not.toBe(his.port);
    expect(await (await fetch(`http://127.0.0.1:${local}/`)).text()).toBe('hello from bob');
    expect((await (await fetch(`http://127.0.0.1:${local}/big`)).arrayBuffer()).byteLength).toBe(3 * 1024 * 1024);

    // Asked for by hand, past the app: Alice's server and the factory's own daemon stay shut.
    const talk = async (port: number): Promise<string> => {
      const stream = await fwd.openPort(id, port);
      let got = '';
      stream.on('data', (d: Buffer) => void (got += String(d))).on('error', () => undefined);
      stream.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      return new Promise((r) => stream.once('close', () => r(got)));
    };
    expect(await talk(his.port)).toContain('hello from bob');
    expect(await talk(hers.port)).toBe('');
    expect(await talk(box.port)).toBe('');

    // Hot reload's websocket: bytes both ways, until Alice takes the work over and Claims it.
    const hmr = net.connect(local, '127.0.0.1');
    let got = '';
    hmr.on('data', (d) => void (got += String(d))).on('error', () => undefined);
    const ended = new Promise<void>((r) => hmr.once('close', () => r()));
    hmr.write('GET /hmr HTTP/1.1\r\nHost: localhost\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n');
    await waitFor(() => got.includes('101'));
    hmr.write('ping');
    await waitFor(() => got.endsWith('ping'));
    box.factory!.access.claim(box.store.getState(), alice.identity.peerId, true, { kind: 'worktree', id: WB });
    await ended;
    await look(() => forwards.length === 0);
  }, 120_000);

  it('a port is theirs only when its folder is theirs alone and nothing else holds it', () => {
    const at = (pid: number, port: number, host = '127.0.0.1'): Listener => ({ pid, port, host, comm: 'node' });
    const facts = new Map<number, ProcFacts>([
      [1, { env: '', cwd: '/w/bob', cmdline: 'vite' }],
      [2, { env: '', cwd: '/var/db', cmdline: 'postgres' }],
      [3, { env: '', cwd: '/shop', cmdline: 'vite' }],
      [4, { env: '', cwd: '/shop/.wt/alice', cmdline: 'vite' }],
    ]);
    const workspaces = [
      { id: 'bob', path: '/w/bob' },
      { id: 'bob-main', path: '/shop' },
      { id: 'alice', path: '/shop/.wt/alice' },
    ];
    const listeners = [
      at(1, 5173, '::'),
      // His server on ::1, a database on 127.0.0.1, one port.
      at(1, 5432, '::1'),
      at(2, 5432),
      at(3, 3000, '0.0.0.0'),
      // Alice's worktree inside the main folder he chats in.
      at(4, 3001),
    ];
    const his = (id: string) => id.startsWith('bob');
    const ports = (list: typeof workspaces, self = 99) => memberServers({ listeners, facts }, list, his, self).map((s) => `${s.host}:${s.port}`).sort();
    expect(ports(workspaces)).toEqual(['127.0.0.1:3000', '::1:5173']);
    // Another member's chat in the same main folder: whose server it is can't be told.
    expect(ports([...workspaces, { id: 'alice-main', path: '/shop' }])).toEqual(['::1:5173']);
    // Beluga's own port is never one.
    expect(ports(workspaces, 1)).toEqual(['127.0.0.1:3000']);
  });
});
