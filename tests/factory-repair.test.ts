import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repairCommand, repairScript } from '../src/machines/factory-repair.js';

const HOMES = ['.beluga', '.beluga-pre'] as const;

/** A home with a factory whose `beluga` keeps whether it runs in a file; its program in `folder`. */
function factoryHome(folder: string): { readonly home: string; readonly up: string } {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-repair-'));
  const up = path.join(home, 'running');
  mkdirSync(path.join(home, '.beluga/factory'), { recursive: true });
  writeFileSync(path.join(home, '.beluga/factory/factory.json'), '{}');
  mkdirSync(path.join(home, '.beluga', folder, 'bin'), { recursive: true });
  const bin = path.join(home, '.beluga', folder, 'bin/beluga');
  writeFileSync(bin, `#!/bin/sh\ncase $1 in status) [ -f '${up}' ] ;; up) : > '${up}' ;; stop) rm -f '${up}' ;; esac\n`);
  chmodSync(bin, 0o755);
  return { home, up };
}

// A session of its own, so /dev/tty isn't the terminal the tests run in (Node takes `detached` here; its types don't list it).
const apart = { detached: true } as object;
const repair = (home: string) => spawnSync('sh', ['-c', repairScript(HOMES)], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8', ...apart });

describe.skipIf(process.platform === 'win32')('repairing a factory over ssh', () => {
  it('puts back the version an interrupted update left aside, and starts it', () => {
    const { home, up } = factoryHome('server.old');
    expect(repair(home).status).toBe(0);
    expect(existsSync(up)).toBe(true);
    expect(existsSync(path.join(home, '.beluga/server/bin/beluga'))).toBe(true);
  });

  it('leaves a Beluga that runs, or that is being updated, as it is', () => {
    const running = factoryHome('server');
    writeFileSync(running.up, 'as it was');
    // No terminal to say yes on.
    expect(repair(running.home).status).toBe(6);
    expect(execFileSync('cat', [running.up], { encoding: 'utf8' })).toBe('as it was');
    const updating = factoryHome('server.old');
    mkdirSync(path.join(updating.home, '.beluga/.install.abc'));
    writeFileSync(path.join(updating.home, '.beluga/.install.abc/swap.sh'), '');
    expect(repair(updating.home).status).toBe(4);
    expect(existsSync(path.join(updating.home, '.beluga/server'))).toBe(false);
  });

  it('takes no host a shell or ssh would read as something else', () => {
    for (const bad of ['-oProxyCommand=x', 'a b', 'a;b', 'a@$(id)', 'a@-b', '']) expect(() => repairCommand(bad, HOMES)).toThrow();
    expect(repairCommand('kayra-admin@build-box.tail1234.ts.net', HOMES)).toContain(' kayra-admin@build-box.tail1234.ts.net "');
  });
});
