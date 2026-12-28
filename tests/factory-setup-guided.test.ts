import { describe, expect, it } from 'vitest';
import { type RootPorts, parsePasswd, rootSetup } from '../src/cli/factory-setup.js';
import type { Io } from '../src/cli/io.js';
import { type ServiceEnv, systemUnit } from '../src/cli/service.js';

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

  it('refuses a user name Linux would not take, before running anything', async () => {
    const p = ports({ systemd: 'running', lingerMakesBus: true });
    expect(await rootSetup({ user: 'a b; rm' }, capture(), p)).toBe(2);
    expect(p.calls).toEqual([]);
  });
});

describe('the user bus', () => {
  it('reads a passwd line', () => {
    expect(parsePasswd('beluga:x:999:999::/home/beluga:/bin/bash')).toEqual({ name: 'beluga', uid: 999, home: '/home/beluga' });
    expect(parsePasswd('nope')).toBeUndefined();
  });
});

export type { ServiceEnv };
