#!/usr/bin/env node
/**
 * What the factory link costs (BLG-1677): a factory and 1 or 10 members on a local DHT, all in this
 * process (as tests/factory-net.ts wires them), idle and busy, the old way and the new way.
 *
 *   before: each member asks `factory.list` every 30 s and makes each call on a fresh link of its
 *           own (hello, the factory's whole state in the welcome, the call, close), as callOverLink did.
 *   after:  each member keeps one link that asked for the feed (BLG-1640): calls on it, and the
 *           factory pushes what changed; a heartbeat while idle.
 *   busy:   the factory renames a chat twice a second, and each member makes a call every 5 s.
 *
 *   node scripts/factory-link-cost.mjs [--seconds 60] [--members 1,10] [--modes before,after]
 *
 * Per run: CPU of this process (all of it: factory and members), its memory at the end, the bytes
 * the factory sent to members' links, and links opened. Prints a Markdown table, then JSON (the proof).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tsImport } from 'tsx/esm/api';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const SECONDS = Number(arg('seconds', 60));
const SIZES = arg('members', '1,10').split(',').map(Number);
const MODES = arg('modes', 'before,after').split(',');
const POLL_MS = 30_000;
const say = (line) => process.stderr.write(`[factory-link-cost] ${line}\n`);

const { default: createTestnet } = await import('hyperdht/testnet.js');
// One module graph: the factory's host registry the server reads is the one filled here.
const parts = await tsImport(path.resolve(import.meta.dirname, 'factory-link-cost-parts.ts'), import.meta.url);
const { DeviceBook, CompanionHost, Store, initialState, DaemonServer, dispatchCall, lazyPort, Machines, attachMachines, generateIdentity, TerminalManager, AskerPresence, encodeFrame, parseDaemonFrame, IPC_VERSION, LINK_TOKEN } = parts;
const host = parts;
const service = parts;

const TOKEN = 't'.repeat(32);
const dirs = [];

async function install(testnet, name, opts = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-link-cost-'));
  dirs.push(dir);
  const identity = generateIdentity();
  const store = new Store(initialState(`${name}'s room`));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const terminals = new TerminalManager();
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const server = new DaemonServer({ session, token: TOKEN, version: '0.9.0', terminals });
  // What the factory sends to members' links, counted as it goes.
  const sent = { bytes: 0, frames: 0 };
  let companion;
  let factory;
  const machines = new Machines({
    dir,
    identity,
    devices,
    node: () => companion.dhtNode(),
    address: () => companion.address(),
    relayUrl: () => companion.relayUrl(),
    name: () => name,
    youName: () => name,
    onFactories: (factories) => store.dispatch({ type: 'factories', factories }),
    version: '0.9.0',
    platform: 'linux',
    removePhone: () => undefined,
    onChange: () => companion.machinesChanged(),
    // Each link a member's app or daemon opens here: what goes out on it is counted.
    adopt: (socket, hello, device) => {
      if (opts.factory) {
        const out = socket.send.bind(socket);
        socket.send = (text) => {
          sent.bytes += text.length;
          sent.frames++;
          out(text);
        };
      }
      server.adoptMachine(socket, hello, device);
    },
    pollMs: opts.pollMs ?? 30_000,
    staggerMs: 0,
    ...(opts.factory ? { factory: lazyPort(() => factory) } : {}),
  });
  attachMachines(session, machines);
  server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
  companion = new CompanionHost({
    identity,
    store,
    devices,
    call: (clientId, method, args) => dispatchCall(session, clientId, method, args),
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
  });
  if (opts.factory) {
    service.writeFactoryFile(dir, { v: 1, name, icon: 'server', createdAt: Date.now() });
    factory = new service.FactoryHere({
      home: dir,
      about: () => machines.factoryAbout(),
      node: () => companion.dhtNode(),
      version: '0.9.0',
      state: () => store.getState(),
      cutOff: (d) => machines.closeLinks(d, 4010, 'gone'),
      relay: { add: (r) => companion.reach.server.add(r), remove: (k) => companion.reach.server.remove(k) },
    });
    host.attachMemberPolicy(session, factory.policy);
    factory.members.onChange(() => host.factoryChanged(session));
  }
  host.attachFactoryHost(session, service.factoryHost(factory, machines));
  await server.listen();
  const askers = new AskerPresence({ store });
  server.clients.onChange(() => askers.linkedNow(server.clients.list().flatMap((c) => (c.kind === 'machine' && c.device ? [c.device.id] : []))));
  await companion.start();
  machines.start();
  await factory?.start();
  const stop = async () => {
    await factory?.stop();
    askers.stop();
    await machines.stop();
    await server.close();
    await companion.stop();
    terminals.closeAll();
  };
  return { name, identity, machines, store, server, factory, sent, stop };
}

/** The old way: a fresh link per call, the factory's whole state in its welcome (callOverLink, removed in BLG-1640). */
async function callOnFreshLink(member, method, args) {
  const record = member.machines.factories()[0];
  const socket = await member.machines.openLink(record);
  member.oldLinks = (member.oldLinks ?? 0) + 1;
  return new Promise((resolve) => {
    const done = () => {
      socket.close(1000);
      resolve();
    };
    const timer = setTimeout(done, 20_000);
    socket.on('message', (text) => {
      const frame = parseDaemonFrame(text);
      if (frame.t === 'welcome') return socket.send(encodeFrame({ t: 'call', id: 'factory-1', method, args }));
      if (frame.t === 'result') {
        clearTimeout(timer);
        done();
      }
    });
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.send(encodeFrame({ t: 'hello', token: LINK_TOKEN, ipc: IPC_VERSION, kind: 'cli', version: '0.9.0', caps: [] }));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function measure(label, box, members, mode, busy) {
  const timers = [];
  const call = (m, method, args) => (mode === 'before' ? callOnFreshLink(m, method, args) : m.machines.callFactory(m.fid, method, args)).catch(() => undefined);
  if (mode === 'before') for (const m of members) timers.push(setInterval(() => void call(m, 'factory.list', []), POLL_MS));
  if (busy) {
    let n = 0;
    timers.push(
      setInterval(() => {
        n++;
        box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: box.work.map((w, i) => ({ ...w, name: i === 0 ? `Fix the login ${n}` : w.name })) }] });
      }, 500),
    );
    for (const m of members) timers.push(setInterval(() => void call(m, 'factory.access.set', [box.fid, { kind: 'chat', id: m.item }, n++ % 2 ? 'open' : 'claimed']), 5_000));
  }
  global.gc?.();
  const bytes0 = box.sent.bytes;
  const frames0 = box.sent.frames;
  const links0 = members.reduce((s, m) => s + (m.oldLinks ?? 0) + (m.machines.factoryLinkStats(m.fid)?.links ?? 0), 0);
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  await sleep(SECONDS * 1000);
  const cpu = process.cpuUsage(cpu0);
  const ms = performance.now() - t0;
  for (const t of timers) clearInterval(t);
  global.gc?.();
  const mem = process.memoryUsage();
  const links = members.reduce((s, m) => s + (m.oldLinks ?? 0) + (m.machines.factoryLinkStats(m.fid)?.links ?? 0), 0) - links0;
  const row = {
    run: label,
    mode,
    members: members.length,
    load: busy ? 'busy' : 'idle',
    cpuPct: +(((cpu.user + cpu.system) / 1000 / ms) * 100).toFixed(2),
    rssMB: +(mem.rss / 1048576).toFixed(1),
    heapMB: +(mem.heapUsed / 1048576).toFixed(1),
    kbPerMin: +((box.sent.bytes - bytes0) / 1024 / (ms / 60_000)).toFixed(1),
    framesPerMin: +((box.sent.frames - frames0) / (ms / 60_000)).toFixed(1),
    linksOpened: links,
  };
  say(JSON.stringify(row));
  return row;
}

const rows = [];
for (const size of SIZES) {
  for (const mode of MODES) {
    const testnet = await createTestnet(3);
    // The old way kept no link and asked every 30 s instead: the new members' own links are closed and never opened again here.
    const box = await install(testnet, 'build-box', { factory: true });
    const members = [];
    for (let i = 0; i < size; i++) {
      const m = await install(testnet, `member${i}`, { pollMs: mode === 'before' ? 3_600_000 : 30_000 });
      await m.machines.joinFactory((await box.factory.invite()).link);
      m.fid = m.machines.factories()[0].cert.device.slice(0, 16);
      m.item = `wt-${String(i).padStart(8, '0')}-mem`;
      members.push(m);
    }
    if (mode === 'before') for (const m of members) m.machines['factoryLinks'].get(m.fid)?.close();
    box.fid = box.machines.factoryAbout().id;
    box.work = members.map((m, i) => ({ id: m.item, name: `Work ${i}`, kind: 'chat', askedBy: { kind: 'member', id: m.identity.peerId, name: m.name }, path: '/tmp/x', projectRoot: '/tmp', createdAt: 1, projectId: 'p1', external: false }));
    box.store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'app', root: '/tmp', base: 'main', workspaces: box.work }] });
    await sleep(2_000);
    say(`${mode}, ${size} member(s): ${box.server.feed.size} feed link(s) open`);
    for (const busy of [false, true]) rows.push(await measure(`${mode}-${size}-${busy ? 'busy' : 'idle'}`, box, members, mode, busy));
    for (const m of members) await m.stop();
    await box.stop();
    await testnet.destroy();
  }
}
for (const d of dirs) rmSync(d, { recursive: true, force: true });

const table = [
  '| Members | Load | Mode | CPU % | RSS MB | Heap MB | KB/min to members | Frames/min | Links opened |',
  '|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.members} | ${r.load} | ${r.mode} | ${r.cpuPct} | ${r.rssMB} | ${r.heapMB} | ${r.kbPerMin} | ${r.framesPerMin} | ${r.linksOpened} |`),
];
process.stdout.write(`${table.join('\n')}\n\n${JSON.stringify({ seconds: SECONDS, rows }, null, 2)}\n`);
process.exit(0);
