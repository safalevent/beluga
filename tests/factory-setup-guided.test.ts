import { describe, expect, it } from 'vitest';
import { type RootPorts, parsePasswd, rootSetup } from '../src/cli/factory-setup.js';
import type { Io } from '../src/cli/io.js';
import { type ServiceEnv, systemUnit, userBusEnv } from '../src/cli/service.js';

function capture(): Io & { readonly text: () => string } {
  let out = '';
  return { out: (t) => void (out += t), err: (t) => void (out += t), text: () => out };
}

interface World {
  user?: string;
  systemd: 'running' | 'none';
  lingerMakesBus: boolean;
}

/** A Linux computer as root sees it: who exists, whether systemd runs, what lingering does. */
function ports(w: World): RootPorts & { calls: string[]; runs: string[][]; files: Map<string, string> } {
  const calls: string[] = [];
  const runs: string[][] = [];
  const files = new Map<string, string>();
  const there = new Set<string>(['/srv/beluga-root/bin/beluga']);
  return {
    calls,
    runs,
    files,
    exec: async (cmd, args) => {
      const line = [cmd, ...args].join(' ');
      calls.push(line);
      if (cmd === 'getent') return w.user ? { code: 0, out: `${w.user}:x:999:999::/home/${w.user}:/bin/bash` } : { code: 2, out: '' };
      if (cmd === 'useradd') {
        w.user = args.at(-1);
        return { code: 0, out: '' };
      }
      if (cmd === 'systemctl' && args[0] === 'is-system-running') return w.systemd === 'none' ? { code: 127, out: '' } : { code: 0, out: 'running' };
      if (cmd === 'loginctl' && w.lingerMakesBus) there.add('/run/user/999/bus');
      if (cmd === 'mv') there.add('/home/beluga/.beluga/server/bin/beluga');
      return { code: 0, out: '' };
    },
    exists: (f) => there.has(f),
    write: (f, t) => void files.set(f, t),
    run: async (cmd, args) => (runs.push([cmd, ...args]), 0),
    serverRoot: '/srv/beluga-root',
    homeName: '.beluga',
    systemUnit,
    systemUnitPath: '/etc/systemd/system/beluga.service',
    busWaitMs: 0,
    sleep: async () => undefined,
  };
}

describe('sudo beluga factory setup', () => {
  it('makes the service user, installs Beluga for it, turns lingering on and runs the rest as it', async () => {
    const p = ports({ systemd: 'running', lingerMakesBus: true });
    const io = capture();
    expect(await rootSetup({ user: 'beluga', name: 'Lucebox' }, io, p)).toBe(0);
    expect(p.calls).toContain('useradd --create-home --shell /bin/bash beluga');
    expect(p.calls).toContain('chown -R beluga: /home/beluga/.beluga');
    expect(p.calls).toContain('loginctl enable-linger beluga');
    expect(p.runs).toEqual([['runuser', '-u', 'beluga', '--', '/home/beluga/.beluga/server/bin/beluga', 'factory', 'setup', '--name', 'Lucebox']]);
    expect(p.files.size).toBe(0);
    expect(io.text()).toContain('Lingering is on for beluga');
  });

  it('falls back to a system unit with User= when the user gets no systemd of its own', async () => {
    const p = ports({ user: 'beluga', systemd: 'running', lingerMakesBus: false });
    expect(await rootSetup({ user: 'beluga' }, capture(), p)).toBe(0);
    const unit = p.files.get('/etc/systemd/system/beluga.service') ?? '';
    expect(unit).toContain('User=beluga');
    expect(unit).toContain('Environment="HOME=/home/beluga"');
    expect(unit).toContain('WantedBy=multi-user.target');
    // The factory first (so the service starts as one), then the rest.
    expect(p.runs.map((r) => r.slice(5).join(' '))).toEqual(['factory setup --until factory', 'factory setup']);
    expect(p.calls).toContain('systemctl restart beluga.service');
  });

  it('refuses a user name Linux would not take, before running anything', async () => {
    const p = ports({ systemd: 'running', lingerMakesBus: true });
    expect(await rootSetup({ user: 'a b; rm' }, capture(), p)).toBe(2);
    expect(p.calls).toEqual([]);
  });

  it('says what to do when the user can’t be made', async () => {
    const p = ports({ systemd: 'running', lingerMakesBus: true });
    const exec = p.exec;
    const io = capture();
    expect(await rootSetup({ user: 'beluga' }, io, { ...p, exec: async (c, a) => (c === 'useradd' ? { code: 9, out: 'useradd: Permission denied' } : exec(c, a)) })).toBe(1);
    expect(io.text()).toContain('What to do: make it yourself');
  });
});

describe('the user bus', () => {
  it('fills what `sudo -iu` leaves out, and keeps what is set', () => {
    expect(userBusEnv(999, {})).toEqual({ XDG_RUNTIME_DIR: '/run/user/999', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/999/bus' });
    expect(userBusEnv(999, { XDG_RUNTIME_DIR: '/tmp/r' }).DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/tmp/r/bus');
  });

  it('reads a passwd line', () => {
    expect(parsePasswd('beluga:x:999:999::/home/beluga:/bin/bash')).toEqual({ name: 'beluga', uid: 999, home: '/home/beluga' });
    expect(parsePasswd('nope')).toBeUndefined();
  });
});

export type { ServiceEnv };

describe('beluga factory setup, as the service user', () => {
  it('says what to do when a step fails, and the next run picks up from there', async () => {
    const { mkdtempSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-setup-'));
    const before = process.env.BELUGA_HOME;
    process.env.BELUGA_HOME = home;
    try {
      const { setupFactory } = await import('../src/cli/factory.js');
      const { hex } = await import('../src/companion/device-crypto.js');
      const { loadDeviceKeys } = await import('../src/machines/device-key.js');
      const id = hex(loadDeviceKeys(path.join(home, 'device-key.json')).device.publicKey);
      let serviceUp = false;
      const deps = {
        service: {
          keep: async () => (serviceUp ? { state: 'ok' as const, words: 'Beluga runs as a service' } : { state: 'fail' as const, words: 'The service isn’t running', fix: 'restart it, then run `beluga factory setup` again.' }),
          restart: async () => undefined,
        },
        answerWaitMs: 2000,
        withLink: async <T,>(use: (link: import('../src/cli/factory.js').FactoryLink) => Promise<T>): Promise<T | undefined> =>
          use({
            list: async () => [{ id, name: 'Lucebox', version: '9.9.9' }] as never,
            invite: async () => ({ link: 'beluga://factory#x', code: 'ABCDEFGHJKLM', expires: Date.now() + 86_400_000 }) as never,
            setupStatus: async () => ({ lines: [{ id: 'projects', state: 'missing', words: 'No project yet' }] }) as never,
            setRole: async () => undefined,
            remove: async () => undefined,
          }),
      };
      const first = capture();
      expect(await setupFactory({ name: 'Lucebox', ask: async () => '' }, first, deps)).toBe(1);
      expect(first.text()).toContain('✗ The service isn’t running');
      expect(first.text()).toContain('What to do: restart it');
      expect(first.text()).not.toContain('beluga://factory');

      serviceUp = true;
      const again = capture();
      expect(await setupFactory({ ask: async () => '' }, again, deps)).toBe(0);
      expect(again.text()).toContain('Picking up where the last setup stopped (service)');
      expect(again.text()).toContain('✓ This computer is the factory Lucebox');
      expect(again.text()).toContain('What to do: add one by its git URL');
      expect(again.text()).toContain('beluga://factory#x');
    } finally {
      if (before === undefined) delete process.env.BELUGA_HOME;
      else process.env.BELUGA_HOME = before;
    }
  });
});
