import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MARK, freshHome, stopDaemon } from '../packages/mac/e2e/daemon.js';
import { alive } from '../scripts/e2e-lock.mjs';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'klaud-e2e-home-'));

/** A process that looks like a klaud daemon (its command line says so). */
function fakeDaemon(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'daemon', '--keep-alive', 'demo'], { stdio: 'ignore' });
  children.push(child);
  return child;
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});

const waitFor = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 50 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
};

// Not on Windows: the Mac app’s e2e tooling (ps, process groups).

describe.skipIf(process.platform === 'win32')('a stale demo home', () => {
  it('stops the daemon an interrupted run left and empties the home', async () => {
    const home = tmp();
    writeFileSync(path.join(home, MARK), '');
    const old = fakeDaemon();
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(path.join(home, 'daemon.json'), JSON.stringify({ pid: old.pid, port: 1 }));
    writeFileSync(path.join(home, 'board.json'), '{}');
    const said = await freshHome(home);
    expect(said.join()).toMatch(`stopped the demo daemon pid ${old.pid}`);
    await waitFor(() => !alive(old.pid!));
    expect(alive(old.pid!)).toBe(false);
    expect(existsSync(path.join(home, 'daemon.json'))).toBe(false);
    expect(existsSync(path.join(home, 'board.json'))).toBe(false);
    expect(existsSync(path.join(home, MARK))).toBe(true);
  });

  it("never stops a process that isn't a daemon (a reused pid)", async () => {
    const home = tmp();
    writeFileSync(path.join(home, MARK), '');
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push(other);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(path.join(home, 'daemon.json'), JSON.stringify({ pid: other.pid }));
    await freshHome(home);
    expect(alive(other.pid!)).toBe(true);
  });

  it("refuses a folder that isn't an e2e home (it could be your real klaud data)", async () => {
    const home = tmp();
    writeFileSync(path.join(home, 'board.json'), '{"real":true}');
    await expect(freshHome(home)).rejects.toThrow(/isn't an e2e home/);
    expect(readFileSync(path.join(home, 'board.json'), 'utf8')).toBe('{"real":true}');
  });
});

// Not on Windows: the Mac app’s e2e tooling (ps, process groups).

describe.skipIf(process.platform === 'win32')('teardown', () => {
  it('stops the demo daemon and clears its files, twice safely', async () => {
    const home = tmp();
    mkdirSync(home, { recursive: true });
    const daemon = fakeDaemon();
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(path.join(home, 'daemon.json'), JSON.stringify({ pid: daemon.pid }));
    await stopDaemon(home);
    await waitFor(() => !alive(daemon.pid!));
    expect(alive(daemon.pid!)).toBe(false);
    expect(existsSync(path.join(home, 'daemon.json'))).toBe(false);
    await expect(stopDaemon(home)).resolves.toBeUndefined();
  });
});
