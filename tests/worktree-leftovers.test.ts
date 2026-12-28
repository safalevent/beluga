import { describe, expect, it } from 'vitest';
import { type Inspected, composeName, containersIn, ownProjects } from '../src/workspaces/docker.js';
import { serverPids } from '../src/workspaces/leftovers.js';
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

  it('leaves other folders’ containers alone', () => {
    expect(containersIn([compose({ labels: { 'com.docker.compose.project': 'beluga', 'com.docker.compose.project.working_dir': '/w/beluga' } })], [W])).toEqual([]);
  });

  it('only calls a Compose project its own when it is named after its folder', () => {
    expect(composeName('/w/beluga/Fix.Login_2')).toBe('fixlogin_2');
    const found = containersIn([compose(), compose({ labels: { 'com.docker.compose.project': 'shared', 'com.docker.compose.project.working_dir': W } })], [W]);
    expect(ownProjects(found, W)).toEqual(['fix-login']);
  });
});
