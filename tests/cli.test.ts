import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Io } from '../src/cli/io.js';
import { logs } from '../src/cli/logs.js';
import { daemonArgs } from '../src/cli/daemon.js';
import { main } from '../src/cli/main.js';
import { builtUi } from './web-helpers.js';
import { stop } from '../src/cli/stop.js';
import { up } from '../src/cli/up.js';
import { parseConfig } from '../src/config.js';
import { clearDaemonInfo, releaseLock } from '../src/daemon/files.js';
import { type RunningDaemon, startDaemon } from '../src/daemon/main.js';
import { waitFor } from './helpers.js';

/** A terminal the test reads back. */
function capture(): Io & { readonly text: () => string; readonly errors: () => string } {
  let out = '';
  let err = '';
  return { out: (t) => void (out += t), err: (t) => void (err += t), text: () => out, errors: () => err };
}

const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  releaseLock();
});

/** The daemon `beluga up` would start, here in the test's process. */
const startHere = async (): Promise<RunningDaemon> => {
  const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '9.9.9', keepAlive: true });
  running.push(d);
  return d;
};

const never = new Promise<string>(() => undefined);
const noForeground = async (): Promise<void> => {
  throw new Error('not in this test');
};

describe('reading what was typed', () => {
  it('`beluga daemon` still takes the web port’s options (BLG-680)', () => {
    expect(daemonArgs(['--keep-alive', 'demo'])).toEqual({ rest: ['demo'], keepAlive: true });
    expect(daemonArgs(['--keep-alive', '--listen', '127.0.0.1:7790', '--allow-host', 'box.tail.ts.net', 'demo'])).toEqual({ rest: ['demo'], keepAlive: true, web: { host: '127.0.0.1', port: 7790, allowedHosts: ['box.tail.ts.net'] } });
    expect(daemonArgs(['--insecure-http', '--listen=0.0.0.0:7777']).web).toMatchObject({ host: '0.0.0.0', insecureHttp: true });
  });
});

describe('beluga up', () => {
  it('starts Beluga in the background and says where it listens', async () => {
    let d: RunningDaemon | undefined;
    const io = capture();
    expect(await up({}, io, { start: async () => ((d = await startHere()), never), foreground: noForeground })).toBe(0);
    expect(io.text()).toContain(`127.0.0.1:${d!.port}`);
    expect(io.text()).toContain('beluga status');
    const again = capture();
    expect(await up({}, again, { start: () => Promise.reject(new Error('started twice')), foreground: noForeground })).toBe(0);
    expect(again.text()).toMatch(/already running on 127\.0\.0\.1:\d+.*started \d+ seconds? ago/);
  });
});

describe('beluga status', () => {
  it('`beluga web` asks the running Beluga for a link, and `web stop` closes its port', async () => {
    const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '9.9.9', keepAlive: true, web: { port: 0, root: builtUi() } });
    running.push(d);
    const io = capture();
    expect(await main(['web'], io)).toBe(0);
    expect(io.text()).toContain(`${d.webUrl}/join#`);
    const list = capture();
    expect(await main(['web', 'sessions'], list)).toBe(0);
    expect(list.text()).toMatch(/No browsers are let in|Safari on macOS {2,}joined/);
    const wrong = capture();
    expect(await main(['web', 'revoke'], wrong)).toBe(1);
    expect(wrong.errors()).toContain('Which browser?');
    const help = capture();
    expect(await main(['web', '--help'], help)).toBe(0);
    expect(help.text()).toContain('beluga web revoke <id or name>');
    expect(await main(['web', 'stop'], capture())).toBe(0);
    expect(d.web.on).toBe(false);
  });

});

describe('beluga stop', () => {
  it('stops the running daemon the way a window would', async () => {
    const d = await startHere();
    const io = capture();
    expect(await stop(io)).toBe(0);
    await d.done;
    expect(io.text()).toContain('Beluga stopped');
  });

});

describe('beluga logs', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-cli-logs-'));
  afterEach(() => rmSync(path.join(dir, 'daemon.log'), { force: true }));
  const file = path.join(dir, 'daemon.log');

  it('follows new lines, whole ones only, across a fresh start, until Ctrl+C', async () => {
    writeFileSync(file, 'old\n');
    const io = capture();
    const ctrlC = new AbortController();
    const following = logs({ follow: true, lines: 10, file, signal: ctrlC.signal }, io);
    appendFileSync(file, 'one\ntw');
    await waitFor(() => io.text().includes('one\n'));
    expect(io.text()).toBe('old\none\n');
    appendFileSync(file, 'o\n');
    await waitFor(() => io.text().endsWith('two\n'));
    // Grown past 5 MB and set aside: the new log is read from its start.
    writeFileSync(file, 'fresh\n');
    await waitFor(() => io.text().endsWith('fresh\n'));
    ctrlC.abort();
    expect(await following).toBe(0);
  });
});
