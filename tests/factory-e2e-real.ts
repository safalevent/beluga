import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import WebSocket from 'ws';
import { readDaemonInfo } from '../src/daemon/files.js';
import { installedVersion } from '../src/core/version.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { waitFor } from './helpers.js';

/**
 * Real Belugas for the whole factory flow (BLG-1653): a factory made with the guided
 * `beluga factory setup`, and members' daemons with no computers of their own, each its own
 * process from the `beluga` command, on a local DHT. The test drives each over its own socket, as
 * the Mac app does. scripts/linux-test.sh --factory-e2e runs it in a Linux container.
 */

export const ROOT = path.resolve(import.meta.dirname, '..');

let testnet: Testnet | undefined;
let bootstrap = '';
const cleanup: Array<() => Promise<void> | void> = [];

export async function startNet(): Promise<void> {
  testnet = await createTestnet(3);
  bootstrap = (testnet.bootstrap as Array<{ host: string; port: number }>).map((b) => `${b.host}:${b.port}`).join(',');
}
export async function stopNet(): Promise<void> {
  for (const fn of cleanup.splice(0).reverse()) await Promise.resolve(fn()).catch(() => undefined);
  await testnet?.destroy();
}

const readIf = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');
/** Each Belugas's log, kept in the scratch folder for a failure's why (git-ignored). */
function keepLog(name: string, text: string): void {
  const dir = path.join(ROOT, '.beluga', 'scratch', 'factory-e2e-logs');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), text);
}

/** In a container the test runs as root; `factory setup` as root makes a service user, so the factory runs as `node` (uid 1000). */
const asUser = (): { uid: number; gid: number } | undefined => (process.platform === 'linux' && process.getuid?.() === 0 ? { uid: 1000, gid: 1000 } : undefined);

function freshHome(prefix: string, settings: Record<string, unknown>): string {
  const home = mkdtempSync(path.join(os.tmpdir(), prefix));
  writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ tunnel: 'p2p', ...settings }));
  writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ roots: [] }));
  return home;
}

/** The `beluga` command from source against a home and the local DHT. */
export function beluga(home: string, args: readonly string[], user?: { uid: number; gid: number }): ChildProcess {
  return spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'src/cli.ts'), ...args], {
    cwd: ROOT,
    env: { ...process.env, HOME: path.dirname(home), TMPDIR: user ? path.dirname(home) : (process.env.TMPDIR ?? os.tmpdir()), BELUGA_HOME: home, BELUGA_DHT_BOOTSTRAP: bootstrap, FORCE_COLOR: '0', CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(user ?? {}),
  });
}

/** A Beluga's daemon, connected as the Mac app connects. */
export async function screen(home: string): Promise<SocketClient> {
  const info = await waitFor(() => readDaemonInfo(path.join(home, 'daemon.json')), 60_000);
  // A daemon still starting can miss the hello's few seconds: ask again.
  const client = await poll(() => SocketClient.connect({ url: `ws://127.0.0.1:${info.port}`, token: info.token, kind: 'cli', version: installedVersion(), timeoutMs: 20_000, connect: (url) => new WebSocket(url) as never }), 90_000, 1000);
  cleanup.push(() => client.close());
  return client;
}

function killDaemonOf(home: string): void {
  const info = readDaemonInfo(path.join(home, 'daemon.json'));
  if (info) {
    try {
      process.kill(info.pid, 'SIGTERM');
    } catch {
      // gone already
    }
  }
}

export interface Factory {
  readonly home: string;
  /** What the guided setup printed. */
  readonly printed: string;
  /** The invite link it printed. */
  readonly link: string;
  readonly client: SocketClient;
}

/** `beluga factory setup --name <name>` on a fresh home: guided, it starts Beluga and prints an invite. */
export async function guidedFactory(name: string): Promise<Factory> {
  const user = asUser();
  // Under the user's own home (as `~/.beluga`), so a root-owned tmp never stands in its way.
  // As another user: under /tmp itself (the test's own temp folder is root's alone).
  const base = mkdtempSync(path.join(user ? '/tmp' : os.tmpdir(), 'beluga-factory-e2e-'));
  const home = path.join(base, '.beluga');
  mkdirSync(home);
  writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ tunnel: 'p2p', computerName: name }));
  writeFileSync(path.join(home, 'projects.json'), JSON.stringify({ roots: [] }));
  if (user) {
    for (const p of [base, home, path.join(home, 'settings.json'), path.join(home, 'projects.json')]) chownSync(p, user.uid, user.gid);
  }
  cleanup.push(() => {
    killDaemonOf(home);
    keepLog(`factory-${name}.log`, readIf(path.join(home, 'logs', 'daemon.log')));
    rmSync(base, { recursive: true, force: true });
  });
  const proc = beluga(home, ['factory', 'setup', '--name', name], user);
  let printed = '';
  proc.stdout!.on('data', (d: Buffer) => void (printed += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => void (printed += d.toString()));
  const code = await new Promise<number | null>((r) => proc.once('exit', r));
  if (code !== 0) throw new Error(`beluga factory setup exited ${code}:\n${printed}`);
  const link = /beluga:\/\/factory#\S+/.exec(printed)?.[0];
  if (!link) throw new Error(`No invite in what setup printed:\n${printed}`);
  return { home, printed, link, client: await screen(home) };
}

export interface Member {
  readonly name: string;
  readonly home: string;
  readonly client: SocketClient;
  readonly log: () => string;
}

/** A member's Beluga: its own daemon, no computers paired. */
export async function memberDaemon(name: string): Promise<Member> {
  const home = freshHome('beluga-member-', { computerName: `${name}’s MacBook` });
  const proc = beluga(home, ['daemon', '--keep-alive', '--no-agent', '--tunnel', 'none', '--name', name]);
  let log = '';
  proc.stdout!.on('data', (d: Buffer) => void (log += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => void (log += d.toString()));
  cleanup.push(async () => {
    proc.kill('SIGTERM');
    await new Promise((r) => (proc.exitCode !== null ? r(undefined) : proc.once('exit', r)));
    keepLog(`${name}.log`, log + readIf(path.join(home, 'logs', 'daemon.log')));
    rmSync(home, { recursive: true, force: true });
  });
  await waitFor(() => existsSync(path.join(home, 'daemon.json')) || proc.exitCode !== null, 60_000);
  if (proc.exitCode !== null) throw new Error(`${name}’s Beluga stopped:\n${log}`);
  return { name, home, client: await screen(home), log: () => log };
}

export const readJsonIn = (file: string): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined);

/** Ask until the answer is there (each ask may take a while: a call over the link). */
export async function poll<T>(fn: () => Promise<T | undefined | false | null>, timeoutMs = 60_000, everyMs = 300): Promise<T> {
  const until = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    if (Date.now() > until) throw new Error(`poll timed out${last ? `: ${String(last)}` : ''}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** The last of the factory's daemon log, for a failure's message. */
export const factoryLog = (f: Factory, lines = 80): string => {
  const file = path.join(f.home, 'logs', 'daemon.log');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n') : '(no daemon.log)';
};

/** A member's screen on the factory: their daemon's door, as the app opens it (calls run there, as them). */
export async function door(member: Member, fid: string): Promise<SocketClient> {
  const info = readDaemonInfo(path.join(member.home, 'daemon.json'))!;
  // Up to 3 minutes, as the app keeps reconnecting: the first link after a join can be slow (BLG-1692).
  const client = await poll(() => SocketClient.connect({ url: `ws://127.0.0.1:${info.port}/machine/${fid.slice(0, 16)}`, token: info.token, kind: 'cli', version: installedVersion(), timeoutMs: 30_000, connect: (url) => new WebSocket(url) as never }), 180_000, 1000);
  cleanup.push(() => client.close());
  return client;
}

/**
 * The team's repo: a bare git origin anyone on this computer can read (the factory runs as another
 * user), with report.sh, which writes out/report.txt (run_on_place brings it back), and a clone of it
 * in the member's own folder.
 */
export function originRepo(): { readonly origin: string; readonly clone: (into: string) => string } {
  const base = mkdtempSync(path.join(process.platform === 'linux' && process.getuid?.() === 0 ? '/tmp' : os.tmpdir(), 'beluga-origin-'));
  chmodSync(base, 0o755);
  const work = path.join(base, 'work');
  const bare = path.join(base, 'team-app.git');
  const git = (cwd: string, ...args: string[]): void => void execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'Kay', GIT_AUTHOR_EMAIL: 'kay@example.com', GIT_COMMITTER_NAME: 'Kay', GIT_COMMITTER_EMAIL: 'kay@example.com' } });
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(work, 'README.md'), '# team-app\n');
  writeFileSync(path.join(work, 'report.sh'), '#!/bin/sh\nmkdir -p out\necho "ran on $(hostname) as $(id -un)" > out/report.txt\necho tests passed\n', { mode: 0o755 });
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'first');
  execFileSync('git', ['clone', '-q', '--bare', work, bare], { stdio: 'ignore' });
  execFileSync('chmod', ['-R', 'a+rX', base]);
  // Served as git://127.0.0.1 (Beluga clones addresses, not folders); moves push their branch there.
  const port = 19418 + Math.floor(Math.random() * 500);
  const daemon = spawn('git', ['daemon', '--export-all', '--enable=receive-pack', '--reuseaddr', `--base-path=${base}`, '--listen=127.0.0.1', `--port=${port}`, base], { stdio: 'ignore' });
  cleanup.push(() => {
    daemon.kill('SIGTERM');
    rmSync(base, { recursive: true, force: true });
  });
  const url = `git://127.0.0.1:${port}/team-app.git`;
  for (let i = 0; i < 50; i++) {
    try {
      execFileSync('git', ['ls-remote', url], { stdio: 'ignore' });
      break;
    } catch {
      execFileSync('sleep', ['0.2']);
    }
  }
  return {
    origin: url,
    clone: (into) => {
      const dir = path.join(into, 'team-app');
      execFileSync('git', ['clone', '-q', url, dir], { stdio: 'ignore' });
      return dir;
    },
  };
}
