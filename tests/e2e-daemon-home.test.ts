import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MARK, freshHome } from '../packages/mac/e2e/daemon.js';
import { alive } from '../scripts/e2e-lock.mjs';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'klaud-e2e-home-'));

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
});

// Not on Windows: the Mac app’s e2e tooling (ps, process groups).

describe.skipIf(process.platform === 'win32')('a stale demo home', () => {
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
