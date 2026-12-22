import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Io } from '../src/cli/io.js';
import { type Exec, LAUNCHD_LABEL, type ServiceEnv, installService, keepUpdatesAlive, launchdPlist, removeService, serviceInstalled, serviceStatus, startService, systemdUnit } from '../src/cli/service.js';

function capture(): Io & { readonly text: () => string; readonly errors: () => string } {
  let out = '';
  let err = '';
  return { out: (t) => void (out += t), err: (t) => void (err += t), text: () => out, errors: () => err };
}

/** systemctl, loginctl and launchctl as a test says they answer; every call is kept. */
function fakeExec(answers: Record<string, { code: number; out?: string }> = {}): Exec & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (cmd: string, args: readonly string[]) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    const hit = Object.entries(answers).find(([k]) => line.startsWith(k));
    return { code: hit?.[1].code ?? 0, out: hit?.[1].out ?? '' };
  }) as Exec & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const envFor = (platform: NodeJS.Platform, exec: Exec): ServiceEnv => ({
  platform,
  home: mkdtempSync(path.join(os.tmpdir(), 'beluga-service-home-')),
  uid: 501,
  user: 'kay',
  command: ['/home/kay/.beluga/server/bin/beluga'],
  env: { PATH: '/usr/local/bin:/usr/bin:/bin', BELUGA_HOME: '/data/beluga' },
  exec,
});

describe('the service files', () => {
  it('a systemd user unit runs `beluga up --foreground`, again only after a failure', () => {
    const unit = systemdUnit({ ...envFor('linux', fakeExec()), command: ['/opt/my "odd" dir/beluga'] });
    expect(unit).toContain('ExecStart="/opt/my \\"odd\\" dir/beluga" "up" "--foreground"');
    expect(unit).toContain('Environment="PATH=/usr/local/bin:/usr/bin:/bin"');
    expect(unit).toContain('Environment="BELUGA_HOME=/data/beluga"');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('WantedBy=default.target');
  });

  it('a unit from before KillMode gets it, and keeps what it had', async () => {
    const exec = fakeExec();
    const e = envFor('linux', exec);
    const file = path.join(e.home, '.config', 'systemd', 'user', 'beluga.service');
    mkdirSync(path.dirname(file), { recursive: true });
    const old = '[Unit]\nDescription=x\n\n[Service]\nExecStart="beluga"\nEnvironment="PATH=/opt/rocm/bin"\n\n[Install]\nWantedBy=default.target\n';
    writeFileSync(file, old);
    expect(await keepUpdatesAlive(e)).toBe(true);
    expect(readFileSync(file, 'utf8').replace('KillMode=process\n', '')).toBe(old);
    expect(exec.calls).toEqual(['systemctl --user daemon-reload']);
    expect(await keepUpdatesAlive(e)).toBe(false);
  });

  it('a launchd agent does the same at login on a Mac', () => {
    const plist = launchdPlist({ ...envFor('darwin', fakeExec()), env: { PATH: '/a&b' } });
    expect(plist).toContain(`<string>${LAUNCHD_LABEL}</string>`);
    expect(plist).toMatch(/<string>\/home\/kay\/.beluga\/server\/bin\/beluga<\/string>\s*<string>up<\/string>\s*<string>--foreground<\/string>/);
    expect(plist).toContain('<string>/a&amp;b</string>');
    expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/);
    expect(plist).toContain('service.log');
  });
});

describe('beluga service on Linux', () => {
  it('installs, enables and starts it, and says how to keep it after logout', async () => {
    const exec = fakeExec({ 'loginctl show-user': { code: 0, out: 'Linger=no' }, 'loginctl enable-linger': { code: 1, out: 'Access denied' } });
    const e = envFor('linux', exec);
    const io = capture();
    expect(await installService(e, io)).toBe(0);
    const unit = path.join(e.home, '.config/systemd/user/beluga.service');
    expect(readFileSync(unit, 'utf8')).toContain('up" "--foreground"');
    expect(exec.calls).toEqual(['systemctl --user show-environment', 'systemctl --user daemon-reload', 'systemctl --user enable --now beluga.service', 'loginctl show-user kay --property=Linger', 'loginctl enable-linger kay']);
    expect(io.text()).toContain('systemd user service');
    expect(io.text()).toContain('sudo loginctl enable-linger kay');
    expect(io.text()).toContain('beluga logs -f');
    expect(serviceInstalled(e)).toBe(true);
    const status = capture();
    serviceStatus(e, status);
    expect(status.text()).toContain('systemd user service');

    expect(await startService(e)).toBeUndefined();
    expect(exec.calls.at(-1)).toBe('systemctl --user start beluga.service');

    const gone = capture();
    expect(await removeService(e, gone)).toBe(0);
    expect(existsSync(unit)).toBe(false);
    expect(exec.calls.slice(-2)).toEqual(['systemctl --user disable --now beluga.service', 'systemctl --user daemon-reload']);
    expect(gone.text()).toContain("won't start by itself");
  });
});

describe('beluga service on a Mac', () => {
  it('loads a launchd agent, starts it with kickstart, and unloads it', async () => {
    const exec = fakeExec({ 'launchctl bootout': { code: 3, out: 'No such process' } });
    const e = envFor('darwin', exec);
    const io = capture();
    expect(await installService(e, io)).toBe(0);
    const plist = path.join(e.home, 'Library/LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    expect(existsSync(plist)).toBe(true);
    expect(exec.calls).toEqual([`launchctl bootout gui/501/${LAUNCHD_LABEL}`, `launchctl bootstrap gui/501 ${plist}`]);
    expect(io.text()).toContain('automatic login');
    await startService(e);
    expect(exec.calls.at(-1)).toBe(`launchctl kickstart gui/501/${LAUNCHD_LABEL}`);
    expect(await removeService(e, capture())).toBe(0);
    expect(existsSync(plist)).toBe(false);
  });
});
