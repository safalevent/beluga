import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SocketClient } from '../src/ipc/socket-client.js';

/**
 * A real daemon starts and answers (BLG-1635): `beluga daemon --keep-alive` in its own process and
 * a fresh BELUGA_HOME, as the Mac app starts it. #906 crash-looped every factory member at start
 * (models-here ran before your computers were attached): this catches a daemon that can't start.
 */

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const START_MS = 25_000;
const ANSWER_MS = 5_000;
/** Lines the daemon logs for a throw it caught at start (src/daemon/main.ts, src/machines/models-here.ts). */
const PROBLEM = /^\S+ (uncaught|unhandled|models-here):.*$/m;

interface Started {
  readonly child: ChildProcess;
  readonly log: () => string;
  readonly home: string;
}

const started: Started[] = [];
afterEach(async () => {
  for (const s of started.splice(0)) await stop(s.child);
});

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => child.kill('SIGKILL'), 5_000);
    child.once('exit', () => (clearTimeout(kill), resolve()));
    child.kill('SIGTERM');
  });
}

function startDaemon(home: string): Started {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(ROOT, 'src/cli.ts'), 'daemon', '--keep-alive'], {
    cwd: ROOT,
    env: { ...process.env, BELUGA_HOME: home, FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  child.stdout?.on('data', (d: Buffer) => (text += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (text += d.toString()));
  const s = { child, log: () => text, home };
  started.push(s);
  return s;
}

/** daemon.json once the daemon serves screens; fails at once if the process ended first. */
async function serving(s: Started): Promise<{ port: number; token: string }> {
  const file = path.join(s.home, 'daemon.json');
  const until = Date.now() + START_MS;
  while (Date.now() < until) {
    if (s.child.exitCode !== null || s.child.signalCode !== null) throw new Error(`The daemon ended at start (${s.child.exitCode ?? s.child.signalCode}):\n${s.log()}`);
    if (existsSync(file)) {
      const info = JSON.parse(readFileSync(file, 'utf8')) as { port?: number; token?: string; pid?: number };
      if (info.pid === s.child.pid && info.port && info.token) return { port: info.port, token: info.token };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`The daemon didn't start within ${START_MS / 1000} s:\n${s.log()}`);
}

const within = <T>(p: Promise<T>, what: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} didn't answer within ${ANSWER_MS / 1000} s`)), ANSWER_MS).unref())]);

const hex = (c: string): string => c.repeat(64);

/** A factory you're a member of, as machines.json keeps it (src/machines/book.ts, kind 'factory'). */
function factoryMembership(): object {
  return {
    cert: { v: 1, owner: 'factoryowner0000000000', ownerKey: 'key', device: hex('a'), link: hex('b'), box: hex('c'), name: 'Lucebox', platform: 'linux', role: 'computer', issuedAt: 1, sig: 'sig' },
    address: hex('d'),
    relays: [],
    name: 'Lucebox',
    pairedAt: 1,
    kind: 'factory',
    role: 'member',
  };
}

async function startsAndAnswers(home: string): Promise<{ machines: unknown; factories: unknown }> {
  const s = startDaemon(home);
  const { port, token } = await serving(s);
  const client = await SocketClient.connect({ url: `ws://127.0.0.1:${port}`, token, kind: 'test', version: '1.0.0' });
  try {
    const machines = await within(client.api.machines.list(), 'machines.list');
    const factories = await within(client.api.factory.list(), 'factory.list');
    // Give a late start-up step (models-here, the factories' first look) a moment to throw.
    await new Promise((r) => setTimeout(r, 1_000));
    expect(s.child.exitCode).toBeNull();
    expect(s.log().match(PROBLEM)?.[0]).toBeUndefined();
    return { machines, factories };
  } finally {
    client.close();
  }
}

// Not on Windows: SIGTERM ends a child there without its exit hooks; the daemon's start is the same code.
describe.skipIf(process.platform === 'win32')('a daemon starting (BLG-1635)', () => {
  it('starts in a fresh home and answers', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'daemon-smoke-'));
    const { machines, factories } = await startsAndAnswers(home);
    expect(machines).toBeDefined();
    expect(factories).toEqual([]);
  }, 45_000);

  it("starts as a factory's member with models-here on, and answers", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'daemon-smoke-member-'));
    writeFileSync(path.join(home, 'machines.json'), JSON.stringify([factoryMembership()]));
    writeFileSync(path.join(home, 'models-here.json'), JSON.stringify({ entries: [] }));
    const { machines } = await startsAndAnswers(home);
    expect(machines).toBeDefined();
  }, 45_000);
});
