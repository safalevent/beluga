import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { homebrewInstall, homebrewUpdateScript } from '../src/cli/homebrew.js';
import type { Io } from '../src/cli/io.js';
import { update } from '../src/cli/update.js';

function capture(): Io & { readonly errors: () => string } {
  let err = '';
  return { out: () => {}, err: (t) => void (err += t), errors: () => err };
}

describe('a server install from Homebrew', () => {
  it('is told apart by its keg, on Apple silicon, Intel and Linux', () => {
    expect(homebrewInstall('/opt/homebrew/Cellar/beluga-server/3.11.0/libexec')).toEqual({ prefix: '/opt/homebrew', formula: 'beluga-server', stableRoot: '/opt/homebrew/opt/beluga-server/libexec' });
    expect(homebrewInstall('/usr/local/Cellar/beluga-server/3.11.0_1/libexec/')?.stableRoot).toBe('/usr/local/opt/beluga-server/libexec');
    expect(homebrewInstall('/home/linuxbrew/.linuxbrew/Cellar/beluga-server/3.12.0/libexec')?.prefix).toBe('/home/linuxbrew/.linuxbrew');
  });

  it('is not the install script’s copy, nor no server install at all', () => {
    expect(homebrewInstall('/Users/kay/.beluga/server')).toBeUndefined();
    expect(homebrewInstall('/opt/homebrew/Cellar/beluga-server/3.11.0')).toBeUndefined();
    expect(homebrewInstall(undefined)).toBeUndefined();
  });

  it('updates with brew upgrade, not the install script', async () => {
    const scripts: string[] = [];
    expect(await update(capture(), { serverRoot: '/opt/homebrew/Cellar/beluga-server/3.11.0/libexec', run: async (s) => (scripts.push(s), 0) })).toBe(0);
    expect(scripts[0]).toContain("'/opt/homebrew/bin/brew' upgrade 'beluga-labs/beluga/beluga-server'");
    expect(scripts[0]).not.toContain('install.sh');
    const failed = capture();
    expect(await update(failed, { serverRoot: '/opt/homebrew/Cellar/beluga-server/3.11.0/libexec', run: async () => 1 })).toBe(1);
    expect(failed.errors()).toContain('brew upgrade beluga-labs/beluga/beluga-server');
  });

  it.skipIf(process.platform === 'win32')('starts Beluga again after the upgrade only when it was running', () => {
    const prefix = mkdtempSync(path.join(os.tmpdir(), 'beluga-brew-'));
    const log = path.join(prefix, 'log');
    const bin = path.join(prefix, 'opt/beluga-server/libexec/bin');
    mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    const tool = (file: string, body: string): void => (writeFileSync(file, `#!/bin/sh\n${body}\n`), chmodSync(file, 0o755));
    tool(path.join(prefix, 'bin/brew'), `echo "brew $*" >> '${log}'`);
    const install = { prefix, formula: 'beluga-server', stableRoot: path.join(prefix, 'opt/beluga-server/libexec') };
    const runWith = (running: boolean): string[] => {
      writeFileSync(log, '');
      tool(path.join(bin, 'beluga'), `echo "beluga $*" >> '${log}'\n[ "$1" != status ] || exit ${running ? 0 : 1}`);
      execFileSync('sh', ['-c', homebrewUpdateScript(install)], { stdio: 'ignore' });
      return readFileSync(log, 'utf8').trim().split('\n');
    };
    expect(runWith(true)).toEqual(['beluga status', 'brew upgrade beluga-labs/beluga/beluga-server', 'beluga stop', 'beluga up']);
    expect(runWith(false)).toEqual(['beluga status', 'brew upgrade beluga-labs/beluga/beluga-server']);
  });
});
