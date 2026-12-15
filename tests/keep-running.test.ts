import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Exec, LAUNCHD_LABEL, type ServiceEnv, launchdPlist } from '../src/cli/service.js';
import { up } from '../src/cli/up.js';
import type { Io } from '../src/cli/io.js';
import { type DeviceRole, keepRunningFile, keepRunningPlan, keepRunningStatus, setKeepRunning, syncKeepRunning } from '../src/machines/keep-running.js';

/** BLG-1329: a computer of yours keeps running when its app quits, through its login service. */

function fakeExec(): Exec & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (cmd: string, args: readonly string[]) => {
    calls.push([cmd, ...args].join(' '));
    return { code: 0, out: '' };
  }) as Exec & { calls: string[] };
  fn.calls = calls;
  return fn;
}

let dir: string;
let before: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-keep-running-'));
  before = process.env.BELUGA_HOME;
  process.env.BELUGA_HOME = dir;
});
afterEach(() => {
  if (before === undefined) delete process.env.BELUGA_HOME;
  else process.env.BELUGA_HOME = before;
});

function setup(platform: NodeJS.Platform, role: DeviceRole) {
  const exec = fakeExec();
  const env: ServiceEnv = {
    platform,
    home: mkdtempSync(path.join(os.tmpdir(), 'beluga-keep-running-user-')),
    uid: 501,
    user: 'kay',
    command: ['/Applications/Beluga.app/Contents/MacOS/node', '/Applications/Beluga.app/Contents/Resources/daemon/dist/cli.js'],
    env: { PATH: '/usr/bin:/bin', BELUGA_SERVICE: '1' },
    exec,
  };
  const state = { role };
  const deps = { dir, role: () => state.role, env };
  const plist = path.join(env.home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
  return { exec, env, state, deps, plist };
}

describe('when to keep running', () => {
  it('a computer of yours keeps running; your app Mac quits as before', () => {
    expect(keepRunningPlan('computer', { v: 1 }, false)).toBe('arm');
    expect(keepRunningPlan('computer', { v: 1 }, true)).toBe('leave');
    expect(keepRunningPlan('app', { v: 1 }, false)).toBe('leave');
  });

  it('what you chose wins, either way', () => {
    expect(keepRunningPlan('app', { v: 1, choice: 'on' }, false)).toBe('arm');
    expect(keepRunningPlan('computer', { v: 1, choice: 'off' }, true)).toBe('disarm');
  });

  it('only a service Beluga put in by itself goes again by itself; one you installed stays', () => {
    expect(keepRunningPlan('app', { v: 1, auto: true }, true)).toBe('disarm');
    expect(keepRunningPlan('app', { v: 1 }, true)).toBe('leave');
  });
});

describe('the login service on a Mac', () => {
  it('a computer of yours gets the launchd agent, started at login, without stopping the daemon that runs', async () => {
    const { deps, plist, exec } = setup('darwin', 'computer');
    const view = await syncKeepRunning(deps);
    expect(view).toMatchObject({ supported: true, on: true, why: 'computer', choice: 'default' });
    const text = readFileSync(plist, 'utf8');
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>BELUGA_SERVICE<\/key>\s*<string>1<\/string>/);
    expect(text).toContain('<string>up</string>');
    // Nothing loaded now: the app hands its daemon over when it quits (daemon.rs), launchd loads it at login.
    expect(exec.calls).toEqual([]);
  });

  it('your app Mac has nothing installed until you turn it on', async () => {
    const { deps, plist } = setup('darwin', 'app');
    expect(await syncKeepRunning(deps)).toMatchObject({ on: false, why: 'off' });
    expect(existsSync(plist)).toBe(false);
    expect(await setKeepRunning(deps, 'on')).toMatchObject({ on: true, why: 'asked', choice: 'on' });
    expect(existsSync(plist)).toBe(true);
  });

  it('Off takes it out so quitting stops Beluga fully, and stays off for a computer', async () => {
    const { deps, plist } = setup('darwin', 'computer');
    await syncKeepRunning(deps);
    expect(await setKeepRunning(deps, 'off')).toMatchObject({ on: false, choice: 'off' });
    expect(existsSync(plist)).toBe(false);
    expect(await syncKeepRunning(deps)).toMatchObject({ on: false });
    expect(existsSync(plist)).toBe(false);
    expect(await setKeepRunning(deps, 'default')).toMatchObject({ on: true, why: 'computer' });
  });

  it('a Mac that stops being a computer has its auto service taken out, and nothing else', async () => {
    const t = setup('darwin', 'computer');
    await syncKeepRunning(t.deps);
    t.state.role = 'app';
    expect(await syncKeepRunning(t.deps)).toMatchObject({ on: false });
    expect(existsSync(t.plist)).toBe(false);
    expect(existsSync(keepRunningFile(dir))).toBe(false);
    // A service you installed yourself (`beluga service install`) stays.
    mkdirSync(path.dirname(t.plist), { recursive: true });
    writeFileSync(t.plist, launchdPlist(t.env));
    expect(await syncKeepRunning(t.deps)).toMatchObject({ on: true, why: 'asked' });
    expect(existsSync(t.plist)).toBe(true);
  });

  it('says where it is without changing anything', () => {
    const { deps } = setup('darwin', 'computer');
    expect(keepRunningStatus(deps)).toMatchObject({ on: false, supported: true });
  });
});

describe('the login service elsewhere', () => {
  it('Linux: a systemd user unit, enabled for login, not started now', async () => {
    const { deps, env, exec } = setup('linux', 'computer');
    expect(await syncKeepRunning(deps)).toMatchObject({ on: true });
    expect(existsSync(path.join(env.home, '.config', 'systemd', 'user', 'beluga.service'))).toBe(true);
    expect(exec.calls).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable beluga.service']);
  });

  it('Windows has none: nothing is said or done', async () => {
    const { deps } = setup('win32', 'computer');
    expect(await syncKeepRunning(deps)).toMatchObject({ supported: false, on: false });
  });
});

describe('beluga up --foreground from the service', () => {
  const capture = (): Io & { errors: () => string } => {
    let err = '';
    return { out: () => undefined, err: (t) => void (err += t), errors: () => err };
  };
  const never = new Promise<string>(() => undefined);

  it('leaves the daemon the Mac app runs be, and exits cleanly so launchd does not start it again', async () => {
    writeFileSync(path.join(dir, 'daemon.json'), JSON.stringify({ pid: process.pid, port: 4000, token: 'x'.repeat(32), version: '0', ipc: 1, room: 'r', startedAt: Date.now() }));
    const io = capture();
    expect(await up({ foreground: true }, io, { start: () => never, foreground: async () => undefined }, true)).toBe(0);
    expect(io.errors()).toContain('the service leaves it be');
    // By hand it still refuses a second one.
    expect(await up({ foreground: true }, capture(), { start: () => never, foreground: async () => undefined }, false)).toBe(1);
  });
});
