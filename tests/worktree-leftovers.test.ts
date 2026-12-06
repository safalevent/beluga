import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type Inspected, composeName, containersIn, ownProjects } from '../src/workspaces/docker.js';
import { closeLeftovers, openIn, serverPids, shortCommand } from '../src/workspaces/leftovers.js';
import type { PortScan } from '../src/workspaces/ports.js';
import { type ProcRow, testProcessesIn } from '../src/workspaces/test-procs.js';

const W = '/w/beluga/fix-login';
const row = (pid: number, ppid: number, line: string): ProcRow => ({ pid, ppid, line });

describe('a worktree going away leaves nothing running (BLG-1173)', () => {
  it('stops everything that carries its tag, but never Claude Code itself', () => {
    const tag = ` BELUGA_WORKTREE=${W}`;
    const rows = [row(10, 5, `node ${W}/scripts/watch.js${tag}`), row(11, 10, `esbuild --watch${tag}`), row(12, 5, `/usr/local/bin/claude --print${tag}`), row(13, 5, 'node /elsewhere/server.js')];
    expect(testProcessesIn(rows, W, true).sort()).toEqual([10, 11]);
    // While it stays, a tagged process that isn't a test run nor left by a Bash command is left alone.
    expect(testProcessesIn(rows, W, false)).toEqual([]);
  });

  it('stops the extra pids it is given, and what runs under them', () => {
    const rows = [row(20, 1, 'npm run dev'), row(21, 20, 'sh -c vite'), row(22, 21, 'node vite'), row(23, 1, 'node other')];
    expect(testProcessesIn(rows, W, true, [20]).sort()).toEqual([20, 21, 22]);
  });

  it('finds a server by its folder, and the scripts above it that work there, never your shell', () => {
    const rows = [row(30, 1, 'login'), row(31, 30, '-zsh'), row(32, 31, 'npm run dev'), row(33, 32, 'sh -c vite'), row(34, 33, 'node /w/beluga/fix-login/node_modules/.bin/vite')];
    const scan: PortScan = { listeners: [{ pid: 34, port: 5173, host: '127.0.0.1', comm: 'node' }], facts: new Map([[34, { env: '', cwd: W, cmdline: 'node vite' }]]) };
    const cwds = new Map([
      [32, W],
      [33, W],
      [31, W],
    ]);
    const { servers, seeds } = serverPids(scan, rows, W, cwds);
    expect([...servers.entries()]).toEqual([[34, [5173]]]);
    expect(seeds).toEqual([32]);
  });

  it('stops going up at a script that works in another folder', () => {
    const rows = [row(40, 1, 'node /tools/runner.js'), row(41, 40, 'node server.js')];
    const scan: PortScan = { listeners: [{ pid: 41, port: 3000, host: '0.0.0.0', comm: 'node' }], facts: new Map([[41, { env: '', cwd: `${W}/api`, cmdline: 'node server.js' }]]) };
    expect(serverPids(scan, rows, W, new Map([[40, '/tools']])).seeds).toEqual([41]);
  });

  it('ignores servers of other folders', () => {
    const scan: PortScan = { listeners: [{ pid: 50, port: 8080, host: '0.0.0.0', comm: 'node' }], facts: new Map([[50, { env: '', cwd: '/w/beluga/fix-login-2', cmdline: 'node' }]]) };
    expect(serverPids(scan, [], W, new Map()).servers.size).toBe(0);
  });

  it('writes the worktree’s path as . in a command', () => {
    expect(shortCommand(`node ${W}/node_modules/.bin/vite --port 5173`, W)).toBe('node ./node_modules/.bin/vite --port 5173');
    expect(shortCommand('/opt/homebrew/Cellar/node@24/bin/node -e 1', W)).toBe('node -e 1');
    expect(shortCommand(`${W}/bin/serve --dev`, W)).toBe('./bin/serve --dev');
    expect(shortCommand('x'.repeat(200), W)).toHaveLength(120);
  });
});

describe('a worktree’s Docker containers', () => {
  const compose = (over: Partial<Inspected> & { labels?: Record<string, string> } = {}): Inspected => ({
    Id: 'abcdef0123456789',
    Name: '/fix-login-db-1',
    Config: { Image: 'postgres:16', Labels: over.labels ?? { 'com.docker.compose.project': 'fix-login', 'com.docker.compose.service': 'db', 'com.docker.compose.project.working_dir': W } },
    State: { Running: true },
    NetworkSettings: { Ports: { '5432/tcp': [{ HostPort: '5432' }, { HostPort: '5432' }], '9000/tcp': null } },
    ...over,
  });

  it('finds what Compose started in its folder, with its published ports', () => {
    expect(containersIn([compose()], [W])).toEqual([{ id: 'abcdef012345', name: 'fix-login-db-1', image: 'postgres:16', running: true, ports: [5432], project: 'fix-login', service: 'db' }]);
  });

  it('finds a container that mounts a folder inside it (Docker Desktop’s /host_mnt too)', () => {
    const plain = (source: string): Inspected => ({ Id: 'ffff00001111', Name: '/web', Config: { Image: 'node:20', Labels: {} }, Mounts: [{ Type: 'bind', Source: source }], State: { Running: false } });
    expect(containersIn([plain(`${W}/app`)], [W])).toHaveLength(1);
    expect(containersIn([plain(`/host_mnt${W}`)], [W])).toHaveLength(1);
    expect(containersIn([plain('/w/beluga/fix-login-2')], [W])).toHaveLength(0);
    expect(containersIn([{ ...plain(`${W}/app`), Mounts: [{ Type: 'volume', Source: `${W}/app` }] }], [W])).toHaveLength(0);
  });

  it('leaves other folders’ containers alone', () => {
    expect(containersIn([compose({ labels: { 'com.docker.compose.project': 'beluga', 'com.docker.compose.project.working_dir': '/w/beluga' } })], [W])).toEqual([]);
  });

  it('only calls a Compose project its own when it is named after its folder', () => {
    expect(composeName('/w/beluga/Fix.Login_2')).toBe('fixlogin_2');
    const found = containersIn([compose(), compose({ labels: { 'com.docker.compose.project': 'shared', 'com.docker.compose.project.working_dir': W } })], [W]);
    expect(ownProjects(found, W)).toEqual(['fix-login']);
  });
});

// Not on Windows: reads ps and lsof.
describe.skipIf(process.platform === 'win32')('stopping them for real', () => {
  const started: ChildProcess[] = [];
  afterEach(() => {
    for (const c of started) c.kill('SIGKILL');
    started.length = 0;
  });

  it('lists a server listening from the folder with its port, then stops it', async () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'leftovers-')));
    const port = await freePort();
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, '127.0.0.1'); setInterval(() => {}, 1000)`], { cwd: dir, stdio: 'ignore' });
    started.push(child);
    await waitFor(async () => (await openIn(dir)).servers.length > 0);
    const open = await openIn(dir);
    expect(open.servers.map((s) => s.ports)).toEqual([[port]]);
    expect(open.servers[0]!.pid).toBe(child.pid);
    const closed = await closeLeftovers(dir);
    expect(closed.processes).toBeGreaterThan(0);
    await waitFor(() => Promise.resolve(child.exitCode !== null || child.signalCode !== null));
  }, 30_000);
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await check()) return;
  throw new Error('timed out');
}
