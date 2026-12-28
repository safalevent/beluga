import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import type { RelayTunnel } from '../src/companion/reach.js';
import { Store, initialState } from '../src/core/store.js';
import { DaemonServer } from '../src/daemon/server.js';
import { IPC_VERSION, encodeFrame, parseDaemonFrame } from '../src/ipc/protocol.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import { Forwarder, serveTunnels } from '../src/machines/forward.js';
import net from 'node:net';
import { realpathSync } from 'node:fs';
import { generateIdentity } from '../src/net/crypto.js';
import { TerminalManager } from '../src/terminal/pty-host.js';
import { posixSh } from '../src/terminal/pty.js';
import { waitFor } from './helpers.js';
import { currentAsker } from '../src/core/client-context.js';

/**
 * The app protocol to each computer (BLG-775), for real on a local DHT: a screen of the app opens
 * ws://127.0.0.1:<port>/machine/<id> with the app's own token and drives the computer's daemon as
 * if it were local: its welcome snapshot, calls, terminals. Admin is refused there, a dropped link
 * comes back by itself and catches up, a forget closes it at once, and the relay carries it when
 * the direct way is blocked.
 */

let testnet: Testnet;
const cleanup: Array<() => Promise<void> | void> = [];
beforeAll(async () => {
  testnet = await createTestnet(3);
}, 30_000);
afterAll(async () => {
  await testnet.destroy();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const TOKEN = 't'.repeat(32);

async function install(name: string, opts: { relay?: RelayTunnel; refuseDirect?: boolean; backoffMs?: number[]; workspaces?: object; onWorktree?: (machineId: string, workspaceId: string) => void } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-door-'));
  const identity = generateIdentity();
  const store = new Store(initialState(`${name}'s room`));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const terminals = new TerminalManager();
  // The daemon's side the door needs: the store, intents, attention.
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined, ...(opts.workspaces ? { workspaces: opts.workspaces } : {}) };
  const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0', terminals });
  let host!: CompanionHost;
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    relay: { add: (r) => host.reach.server.add(r), remove: (k) => host.reach.server.remove(k) },
    name: () => name,
    version: '0.9.0',
    platform: 'linux',
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    adopt: (socket, hello, device) => server.adoptMachine(socket, hello, device),
    backoffMs: opts.backoffMs ?? [100, 200, 400],
    retryMs: 300,
    pollMs: 60_000,
    staggerMs: 0,
    ...(opts.refuseDirect ? { refuseDirect: true } : {}),
    ...(opts.onWorktree ? { onWorktree: opts.onWorktree } : {}),
    tunnels: (socket) => void serveTunnels(socket),
  });
  attachMachines(session, machines);
  server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
  host = new CompanionHost({
    identity,
    store,
    devices,
    call: async () => ({ ok: true, value: undefined }),
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1', ...(opts.refuseDirect ? { refuseDirect: true } : {}) },
    ...(opts.relay ? { relay: opts.relay } : {}),
    coalesceMs: 50,
    machines,
  });
  const port = await server.listen();
  cleanup.push(async () => {
    await machines.stop();
    await server.close();
    await host.stop();
    terminals.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { name, dir, identity, host, machines, store, server, port, terminals };
}

type Install = Awaited<ReturnType<typeof install>>;

async function join(app: Install, computer: Install): Promise<string> {
  const info = await computer.machines.pairStart();
  await app.machines.joinStart(info.link);
  const added = await app.machines.joinApprove();
  await waitFor(() => computer.machines.pairStatus().last?.kind === 'joined', 10_000);
  return added.id;
}

/** A screen of the app on one of its computers, as the Mac app's would open it. */
async function screenOn(app: Install, id: string): Promise<SocketClient> {
  const client = await SocketClient.connect({ url: `ws://127.0.0.1:${app.port}/machine/${id}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
  cleanup.push(() => client.close());
  return client;
}

describe('driving a computer from the app', () => {
  it('a screen on /machine/<id> gets the computer’s welcome snapshot, and its calls and terminals go there', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const id = await join(app, mini);
    mini.store.dispatch({ type: 'system', text: 'hello from the mini', id: 'm1', ts: 1 });

    const screen = await screenOn(app, id);
    expect(screen.store.getDomain().room).toBe("mini's room");
    expect(screen.store.getDomain().log.some((l) => l.id === 'm1')).toBe(true);
    // Live: what happens there shows here.
    mini.store.dispatch({ type: 'system', text: 'and then', id: 'm2', ts: 2 });
    await waitFor(() => screen.store.getDomain().log.some((l) => l.id === 'm2'), 10_000);
    // A call runs on the computer: its own device set answers.
    const devices = (await screen.call('machines.devices')) as Array<{ name: string; self: boolean }>;
    expect(devices.find((d) => d.self)?.name).toBe('mini');
    // The computer sees one screen of kind machine.
    expect(mini.server.clients.list().map((c) => c.kind)).toEqual(['machine']);

    // A terminal there, typed into from here.
    mini.terminals.open('shell-1', { cwd: os.tmpdir(), cols: 80, rows: 24, shell: posixSh() ?? '/bin/sh', args: ['-i'], env: { PS1: '$ ', ENV: '' } });
    const term = screen.attachTerminal('shell-1');
    let out = '';
    term.onData((d) => (out += d));
    term.write('echo over-the-link\n');
    await waitFor(() => out.includes('over-the-link\r\n') || /over-the-link\s*\n/.test(out.split('echo over-the-link').slice(1).join('')), 15_000);
  }, 120_000);

  it('the app’s token never crosses the link, and nothing but frames does (no files served)', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const id = await join(app, mini);
    // A wrong token is turned away at the app's own door.
    await expect(SocketClient.connect({ url: `ws://127.0.0.1:${app.port}/machine/${id}`, token: 'x'.repeat(32), kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 5_000 })).rejects.toThrow();
    // The hello the computer gets carries no token of the app's.
    const record = app.machines.book.get(id)!;
    const link = await app.machines.openLink(record);
    const said: string[] = [];
    const original = mini.server.adoptMachine.bind(mini.server);
    mini.server.adoptMachine = (socket, hello) => (said.push(hello), original(socket, hello));
    await screenOn(app, id);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain(TOKEN);
    link.close(1000);
    // Plain HTTP on the door is no web server: no page, no file.
    const res = await fetch(`http://127.0.0.1:${app.port}/machine/${id}`).catch(() => undefined);
    expect(res === undefined || res.status >= 400).toBe(true);
  }, 120_000);

  it('work started over the link remembers which device asked, from its certificate only (BLG-1340)', async () => {
    const seen: Array<{ asker: unknown; opts: unknown }> = [];
    const workspaces = { startChat: async (_p: string, _t: string, _d: unknown, opts: unknown) => void seen.push({ asker: currentAsker(), opts }) };
    const app = await install('MacBook');
    const mini = await install('mini', { workspaces });
    const id = await join(app, mini);
    // A screen that shows notices, as the Mac app's does.
    const shownNotes: unknown[] = [];
    const screen = await SocketClient.connect({ url: `ws://127.0.0.1:${app.port}/machine/${id}`, token: TOKEN, kind: 'test', version: '0.9.0', caps: { notify: async (n: unknown) => void shownNotes.push(n) } as never, connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
    cleanup.push(() => screen.close());
    const appDevice = app.machines.set.self()!;
    // The client the computer sees carries the app's device, from the link's certificate.
    const [client] = mini.server.clients.list();
    expect(client?.device).toEqual({ kind: 'device', id: appDevice.device.slice(0, 16), name: 'MacBook' });
    // A start call: the work's asker is that device; what the caller sends for it is dropped.
    await screen.call('workspaces.startChat', 'p', 'hi', null, { askedBy: { kind: 'device', id: 'ffffffffffffffff', name: 'Fake' } } as never);
    expect(seen[0]?.asker).toEqual({ kind: 'device', id: appDevice.device.slice(0, 16), name: 'MacBook' });
    expect(seen[0]?.opts).not.toHaveProperty('askedBy');
    // The computer's own screen asks for nothing on anyone's behalf.
    const own = await SocketClient.connect({ url: `ws://127.0.0.1:${mini.port}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 10_000 });
    cleanup.push(() => own.close());
    await own.call('workspaces.startChat', 'p', 'hi');
    expect(seen[1]?.asker).toBeUndefined();
    // A notice for that device goes to its screen (BLG-1341); one for a device not linked goes nowhere.
    expect(mini.server.notifyDevice(appDevice.device.slice(0, 16), [{ title: 'Allow?', body: 'npm test', sound: false }])).toBe(true);
    expect(mini.server.notifyDevice('ffffffffffffffff', [{ title: 'Allow?', body: 'npm test', sound: false }])).toBe(false);
    await waitFor(() => shownNotes.length === 1, 10_000);
    // Take Over Here is the computer's own: refused from the device that asked.
    await expect(screen.call('workspaces.takeOver', 'ws-1')).rejects.toThrow();
  }, 120_000);

  it('admin is refused to a screen driving a computer, in plain words', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const screen = await screenOn(app, await join(app, mini));
    for (const method of ['web.link', 'machines.forget', 'machines.pair.start', 'companion.pair.start', 'companion.devices.remove'] as const) {
      const args = method === 'machines.forget' || method === 'companion.devices.remove' ? ['0123456789abcdef'] : method === 'web.link' ? [] : [];
      await expect((screen.call as (m: string, ...a: unknown[]) => Promise<unknown>)(method, ...args)).rejects.toThrow(/not from a screen driving it/);
    }
    expect(mini.machines.pairStatus().open).toBeUndefined();
  }, 120_000);

  it('a read cut off by a drop is asked again once back; a change says it may have run (BLG-1724)', async () => {
    let ran = 0;
    let reads = 0;
    const never = new Promise<never>(() => undefined);
    const workspaces = { branches: async () => (reads++ === 0 ? never : ['main']), startChat: async () => (ran++, never) };
    const app = await install('MacBook', { backoffMs: [100, 200] });
    const mini = await install('mini', { workspaces });
    const id = await join(app, mini);
    const screen = await screenOn(app, id);
    const read = screen.call('workspaces.branches', 'p');
    const change = screen.call('workspaces.startChat', 'p', 'hi').catch((err: Error) => err.message);
    await waitFor(() => reads === 1 && ran === 1, 10_000);
    mini.machines.closeLinks(app.machines.set.self()!.device);
    expect(await change).toMatch(/may have run there/);
    expect(await read).toEqual(['main']);
    expect([reads, ran]).toEqual([2, 1]);
  }, 120_000);

  it('forgetting cuts the link at once, either way', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const aws = await install('aws');
    const miniId = await join(app, mini);
    const awsId = await join(app, aws);
    const onMini = await screenOn(app, miniId);
    const onAws = await screenOn(app, awsId);
    const closed = (s: SocketClient): Promise<string> => new Promise((r) => s.onClose(r));
    // Forgotten on the app: the app's own screens on it close.
    const miniGone = closed(onMini);
    app.machines.forget(miniId);
    expect(await miniGone).toBeTruthy();
    // The app forgotten on a computer: that computer turns it away now.
    const awsGone = closed(onAws);
    const appId = aws.machines.devicesInSet().find((d) => d.role === 'app')!.id;
    aws.machines.forget(appId);
    expect(await awsGone).toBeTruthy();
    expect(aws.server.clients.list()).toEqual([]);
  }, 180_000);

  it('a computer on another protocol says so in plain words, and which side to update', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const id = await join(app, mini);
    const link = await app.machines.openLink(app.machines.book.get(id)!);
    const frames: string[] = [];
    const code = new Promise<number>((r) => link.once('close', r));
    link.on('message', (t) => frames.push(t));
    link.send(encodeFrame({ t: 'hello', token: 'x'.repeat(20), ipc: IPC_VERSION + 1, kind: 'mac', version: '9.0.0', caps: [] }));
    expect(await code).toBe(4004);
    const bye = parseDaemonFrame(frames[0]!);
    expect(bye).toMatchObject({ t: 'bye', update: 'computer' });
    expect(bye.t === 'bye' && bye.reason).toMatch(/mini runs an older Beluga \(0\.9\.0\).*Update It runs `beluga update` there/);
  }, 120_000);
});

/** A port free on this Mac now (another process may still take it before it's used). */
async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as net.AddressInfo).port;
  await new Promise((r) => probe.close(r));
  return port;
}

describe('a port of this Mac shared with a computer (BLG-804)', () => {
  it('is reachable from the worktree there at localhost, unsharing closes it at once, and it goes with the worktree', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const id = await join(app, mini);
    const wt = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-share-wt-')));
    cleanup.push(() => rmSync(wt, { recursive: true, force: true }));
    const project = { id: 'p', name: 'shop', root: wt, base: 'main', workspaces: [{ id: 'ws-1', path: wt }] };
    mini.store.dispatch({ type: 'projects', projects: [project] as never });
    // A local database on this Mac (stand-in): it answers and stays connected.
    const db = net.createServer((sock) => sock.write('from the laptop\n'));
    await new Promise<void>((r) => db.listen(0, '127.0.0.1', r));
    cleanup.push(() => void db.close());
    const dbPort = (db.address() as net.AddressInfo).port;
    // The port shared: free on this Mac, so the computer (this same Mac, in the test) can take it.
    let shared = await freePort();

    await screenOn(app, id);
    let on: Readonly<Record<string, string>> = {};
    const fwd = new Forwarder({
      live: () => app.machines.door.live(),
      machineName: () => 'mini',
      call: (m, method, args) => app.machines.door.call(m, method, args),
      openLink: (m) => app.machines.openLink(app.machines.book.get(m)!),
      publish: () => undefined,
      publishShares: (_s, o) => void (on = o),
      // Both ends on one Mac: this Mac's side reaches the stand-in for the shared port.
      connect: (port) => net.connect(port === shared ? dbPort : port, '127.0.0.1'),
      pollMs: 60_000,
    });
    cleanup.push(() => fwd.stop());
    await fwd.tick();
    expect(on).toEqual({ 'ws-1': id });
    await expect(fwd.share('nope', shared)).rejects.toThrow(/isn’t on one of your computers/);
    // A free port can be taken by another test's server before the computer listens on it: another one then.
    for (let i = 0; ; i++) {
      const done = await fwd.share('ws-1', shared).catch((err: unknown) => {
        if (i < 4 && err instanceof Error && /already uses port/.test(err.message)) return undefined;
        throw err;
      });
      if (done) {
        expect(done).toEqual([{ machineId: id, workspaceId: 'ws-1', port: shared }]);
        break;
      }
      shared = await freePort();
    }

    // From the worktree's side: localhost:<shared> reaches this Mac's service.
    const conn = net.connect(shared, '127.0.0.1');
    const first = await new Promise<string>((resolve) => conn.once('data', (d) => resolve(String(d))));
    expect(first).toBe('from the laptop\n');
    // Unsharing closes what's connected at once, and the port there.
    const closed = new Promise<void>((resolve) => conn.once('close', () => resolve()));
    expect(fwd.unshare('ws-1', shared)).toEqual([]);
    await closed;
    for (let i = 0; i < 50; i++) {
      const refused = await new Promise<boolean>((resolve) => {
        const c = net.connect(shared, '127.0.0.1');
        c.once('error', () => resolve(true));
        c.once('connect', () => (c.destroy(), resolve(false)));
      });
      if (refused) break;
      await new Promise((r) => setTimeout(r, 100));
      if (i === 49) throw new Error('still listening after Unshare');
    }

    // Shared again, then the worktree goes: the share goes with it.
    await fwd.share('ws-1', shared);
    mini.store.dispatch({ type: 'projects', projects: [{ ...project, workspaces: [] }] as never });
    await fwd.tick();
    expect(fwd.shares()).toEqual([]);
    expect(on).toEqual({});
  }, 120_000);
});

describe('what the computer may ask of your app (BLG-776)', () => {
  it('notices reach your app; web pages open; files, other schemes and zoom never do', async () => {
    const app = await install('MacBook');
    const mini = await install('mini');
    const id = await join(app, mini);
    const told: unknown[] = [];
    const opened: unknown[] = [];
    const zoomed: unknown[] = [];
    const screen = await SocketClient.connect({
      url: `ws://127.0.0.1:${app.port}/machine/${id}`,
      token: TOKEN,
      kind: 'test',
      version: '0.9.0',
      connect: (url) => new WebSocket(url) as never,
      timeoutMs: 20_000,
      caps: { notify: (n: unknown) => void told.push(n), openExternal: (u: unknown) => void opened.push(u), zoom: (d: unknown) => (zoomed.push(d), { ok: true, message: '' }) },
    });
    cleanup.push(() => screen.close());
    // The computer sees a screen that can notify and open pages, and not zoom.
    expect([...mini.server.clients.list()[0]!.caps].sort()).toEqual(['notify', 'openExternal']);
    mini.server.notify([{ title: 'Claude finished on mini', body: 'add-auth' }]);
    await waitFor(() => told.length === 1, 10_000);
    expect(told[0]).toMatchObject({ title: 'Claude finished on mini' });
    await mini.server.callCap('openExternal', ['https://github.com/kayraucklnc/beluga/pull/1']);
    expect(opened).toEqual(['https://github.com/kayraucklnc/beluga/pull/1']);
    await expect(mini.server.callCap('openExternal', ['file:///etc/hosts'])).rejects.toThrow(/only web pages/);
    await expect(mini.server.callCap('openExternal', ['vscode://file/etc/hosts'])).rejects.toThrow(/only web pages/);
    await expect(mini.server.callCap('zoom', ['in'])).rejects.toThrow(/No screen can zoom/);
    expect(opened).toHaveLength(1);
    expect(zoomed).toEqual([]);
  }, 120_000);
});

describe('the relay', () => {
  it('carries the whole app protocol when the direct way is blocked', async () => {
    const tunnel: RelayTunnel = async (port) => ({ url: `ws://127.0.0.1:${port}/companion`, close: () => undefined });
    const mini = await install('mini', { relay: tunnel, refuseDirect: true });
    const app = await install('MacBook', { refuseDirect: true });
    // The pairing link names the relay once it's up.
    await mini.machines.pairStart();
    await waitFor(() => mini.host.relayUrl(), 20_000);
    const info = await mini.machines.pairStart();
    expect(info.link).toContain('?r=');
    await app.machines.joinStart(info.link);
    const added = await app.machines.joinApprove();
    expect(app.machines.book.get(added.id)!.relays.length).toBeGreaterThan(0);
    mini.store.dispatch({ type: 'system', text: 'through the relay', id: 'r1', ts: 1 });
    const screen = await screenOn(app, added.id);
    expect(screen.store.getDomain().log.some((l) => l.id === 'r1')).toBe(true);
    expect(((await screen.call('machines.devices')) as unknown[]).length).toBeGreaterThan(0);
  }, 120_000);
});

