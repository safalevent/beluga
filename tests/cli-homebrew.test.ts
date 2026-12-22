import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { homebrewInstall, homebrewUpdateScript } from '../src/cli/homebrew.js';

describe('a server install from Homebrew', () => {
  it('is told apart by its keg, on Apple silicon, Intel and Linux', () => {
    expect(homebrewInstall('/opt/homebrew/Cellar/beluga-server/3.11.0/libexec')).toEqual({ prefix: '/opt/homebrew', formula: 'beluga-server', stableRoot: '/opt/homebrew/opt/beluga-server/libexec' });
    expect(homebrewInstall('/usr/local/Cellar/beluga-server/3.11.0_1/libexec/')?.stableRoot).toBe('/usr/local/opt/beluga-server/libexec');
    expect(homebrewInstall('/home/linuxbrew/.linuxbrew/Cellar/beluga-server/3.12.0/libexec')?.prefix).toBe('/home/linuxbrew/.linuxbrew');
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
