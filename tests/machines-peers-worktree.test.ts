import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { deviceId } from '../src/companion/devices.js';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { ShareService } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { DaemonServer } from '../src/daemon/server.js';
import { IPC_VERSION, encodeFrame } from '../src/ipc/protocol.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { LINK_TOKEN } from '../src/machines/door.js';
import { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import { generateIdentity } from '../src/net/crypto.js';
import type { AskedBy } from '../src/shared/asked-by.js';
import { TerminalManager } from '../src/terminal/pty-host.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { waitFor } from './helpers.js';

/**
 * Two installs of one account, each the same you (BLG-1368): Macs that both have the app are peers,
 * and each starts a worktree on the other through the device link, as the Runs on row does
 * (packages/mac/src/machines/start-there.ts make: workspaces.startWorktree on that computer's screen).
 * Each host's state lists the worktree with askedBy naming the device that asked. A headless
 * computer of yours is never let in to drive one.
 *
 * For real: a daemon server, companion host and device set each, on a local DHT, with a small git
 * project on each side.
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
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' }).toString();

/** A small project of its own, and the worktree controller over it (the daemon's session.workspaces). */
async function projectIn(base: string): Promise<{ store: Store; ctl: WorkspaceController }> {
  const repo = path.join(base, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  const wsStore = new WorkspaceStore(path.join(base, 'home'));
  wsStore.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  const store = new Store(initialState('room'));
  const ctl = new WorkspaceController({
    manager: new WorkspaceManager(wsStore),
    store,
    shares: new ShareService([]),
    selfId: () => 'me',
    toast: () => undefined,
    intend: () => undefined,
    askClaude: () => undefined,
    claudeHome: path.join(base, 'claude'),
    moveToTrash: async () => undefined,
  });
  await ctl.refresh();
  return { store, ctl };
}

/** One install of Beluga as the daemon runs it: `screen` says whether it runs the app (a peer) or is headless (a computer). */
async function install(name: string, screen: boolean) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-peer-tree-')));
  const dir = path.join(base, 'beluga');
  mkdirSync(dir);
  const identity = generateIdentity();
  const { store, ctl } = await projectIn(base);
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const terminals = new TerminalManager();
  const session = { store, workspaces: ctl, nameTask: async () => undefined, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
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
    platform: screen ? 'macos' : 'linux',
    screen: () => screen,
    removePhone: (id) => void host.removeDevice(id),
    onChange: () => host.machinesChanged(),
    adopt: (socket, hello, device) => server.adoptMachine(socket, hello, device),
    backoffMs: [100, 200, 400],
    retryMs: 300,
    pollMs: 60_000,
    staggerMs: 0,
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
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
  });
  const port = await server.listen();
  cleanup.push(async () => {
    await machines.stop();
    await server.close();
    await host.stop();
    terminals.closeAll();
    rmSync(base, { recursive: true, force: true });
  });
  await host.start();
  machines.start();
  return { name, dir, store, machines, server, port };
}
type Install = Awaited<ReturnType<typeof install>>;

/** `adder` adds `other` (its pairing, both pictures, Add). */
async function add(adder: Install, other: Install): Promise<void> {
  const info = await other.machines.pairStart();
  const offer = await adder.machines.joinStart(info.link);
  expect(other.machines.pairStatus().open?.waiting?.fingerprint).toBe(offer.fingerprint);
  await adder.machines.joinApprove();
  await waitFor(() => other.machines.pairStatus().last?.kind === 'joined', 10_000);
}

const idOf = (i: Install): string => deviceId(i.machines.set.self()!);
const askerOf = (i: Install): AskedBy => ({ kind: 'device', id: idOf(i), name: i.name });
const projectOf = (i: Install): string => i.store.getState().projects.find((p) => p.root)!.id;
const worktreeIn = (i: Install, id: string) => i.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id);

/** A screen of `from` on `to`, as the Mac app opens /machine/<id>, and a worktree started there as the Runs on row does. */
async function startOn(from: Install, to: Install, text: string): Promise<string> {
  const screen = await SocketClient.connect({ url: `ws://127.0.0.1:${from.port}/machine/${idOf(to)}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
  cleanup.push(() => screen.close());
  const id = (await screen.call('workspaces.startWorktree', projectOf(to), text, { quiet: true })) as string | undefined;
  expect(id).toBeTruthy();
  return id!;
}

describe('two installs of one account', () => {
  it('each starts a worktree on the other through the device link, and each host lists it as asked by the other', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    await add(studio, air);
    expect(studio.machines.set.isPeer).toBe(true);
    expect(air.machines.set.isPeer).toBe(true);
    expect(studio.machines.list().map((m) => m.name)).toEqual(['Air']);
    expect(air.machines.list().map((m) => m.name)).toEqual(['Studio']);

    // From the Studio, on the Air.
    const onAir = await startOn(studio, air, 'fix the login redirect');
    await waitFor(() => worktreeIn(air, onAir)?.kind === 'worktree' && !worktreeIn(air, onAir)?.pending, 30_000);
    expect(worktreeIn(air, onAir)?.askedBy).toEqual(askerOf(studio));
    expect(worktreeIn(studio, onAir)).toBeUndefined();

    // From the Air, on the Studio.
    const onStudio = await startOn(air, studio, 'add a settings page');
    await waitFor(() => worktreeIn(studio, onStudio)?.kind === 'worktree' && !worktreeIn(studio, onStudio)?.pending, 30_000);
    expect(worktreeIn(studio, onStudio)?.askedBy).toEqual(askerOf(air));
    expect(worktreeIn(air, onStudio)).toBeUndefined();
  }, 180_000);

  it('a headless computer of yours is refused when it asks to drive one, and nothing is started', async () => {
    const studio = await install('Studio', true);
    const air = await install('Air', true);
    const box = await install('build-box', false);
    await add(studio, air);
    await add(studio, box);
    expect(studio.machines.set.self()!.peer).toBe(true);
    // The box keeps the Studio in its book (it added it), and dials its door with its own computer key.
    const there = box.machines.book.get(idOf(studio));
    expect(there).toBeDefined();
    const before = studio.store.getState().projects.flatMap((p) => p.workspaces).length;
    const socket = await box.machines.openLink(there!);
    const closed = new Promise<number>((resolve) => socket.once('close', (code: number) => resolve(code)));
    socket.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'mac', version: '0.9.0', caps: [] }));
    socket.send(encodeFrame({ t: 'call', id: '1', method: 'workspaces.startWorktree', args: [projectOf(studio), 'from the box', { quiet: true }] }));
    expect(await closed).toBe(4001);
    expect(studio.server.clients.list().some((c) => c.device?.id === idOf(box))).toBe(false);
    expect(studio.store.getState().projects.flatMap((p) => p.workspaces)).toHaveLength(before);
    // Nor through its own screen: a computer drives nothing.
    expect(box.machines.drives(there!)).toBe(false);
    // The Air, a peer, is let in to the same Studio.
    const ok = await startOn(air, studio, 'a peer may');
    await waitFor(() => worktreeIn(studio, ok)?.kind === 'worktree', 30_000);
  }, 180_000);
});
