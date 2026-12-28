import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tarCommand } from '../src/shared/tar.js';

const INSTALL = path.resolve('scripts/install.sh');
const LAUNCHER = path.resolve('scripts/server-launcher.sh');

/** A bundle shaped like build-server.mjs's, whose "Node" is a shell script: installs in a blink. */
function fakeBundle(version: string): string {
  const stage = mkdtempSync(path.join(os.tmpdir(), 'beluga-fake-bundle-'));
  const top = path.join(stage, 'beluga');
  for (const dir of ['bin', 'node', 'daemon/dist']) mkdirSync(path.join(top, dir), { recursive: true });
  writeFileSync(path.join(top, 'bin/beluga'), readFileSync(LAUNCHER));
  // "node cli.js <command>": version says which bundle this is; status says nothing runs.
  writeFileSync(path.join(top, 'node/node'), `#!/bin/sh\n[ "$1" = --version ] && exit 0\ncase $2 in version) echo "Beluga ${version} from $BELUGA_SERVER_ROOT" ;; status) exit 1 ;; esac\n`);
  writeFileSync(path.join(top, 'daemon/dist/cli.js'), '');
  chmodSync(path.join(top, 'bin/beluga'), 0o755);
  chmodSync(path.join(top, 'node/node'), 0o755);
  const tarball = path.join(stage, 'beluga-server.tar.gz');
  execFileSync(tarCommand(), ['-czf', tarball, '-C', stage, 'beluga']);
  return tarball;
}

const install = (home: string, tarball: string): string =>
  execFileSync('sh', [INSTALL], { env: { PATH: process.env.PATH, HOME: home, BELUGA_DOWNLOAD_URL: `file://${tarball}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

describe.skipIf(process.platform === 'win32')('the install script', () => {
  it('installs to ~/.beluga/server and links beluga into ~/.local/bin, no sudo; running it again updates in place', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-install-home-'));
    const first = install(home, fakeBundle('1.0.0'));
    const server = path.join(home, '.beluga', 'server');
    expect(first).toContain(`Installed Beluga 1.0.0 from ${server}`);
    expect(first).toContain("isn't on your PATH yet");
    expect(first).toContain('Next: `beluga setup`');
    const link = path.join(home, '.local', 'bin', 'beluga');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(path.join(server, 'bin', 'beluga'));
    // Through the link, the launcher finds its own folder.
    expect(execFileSync(link, ['version'], { encoding: 'utf8' }).trim()).toBe(`Beluga 1.0.0 from ${server}`);

    const second = install(home, fakeBundle('1.1.0'));
    expect(second).toContain('Installed Beluga 1.1.0');
    expect(execFileSync(link, ['version'], { encoding: 'utf8' })).toContain('1.1.0');
    expect(existsSync(`${server}.old`)).toBe(false);
  });
});
