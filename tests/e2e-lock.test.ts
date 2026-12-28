import { type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type E2eRun, processesOf, readLock, releaseLock, tryLock, waitingLine } from '../scripts/e2e-lock.mjs';

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'klaud-lock-'));
const run = (over: Partial<E2eRun> = {}): E2eRun => ({ id: 'r1', pid: process.pid, name: 'KLD-39', worktree: '/w/kld-39', startedAt: Date.now(), groups: [], ...over });

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) {
    try {
      process.kill(-c.pid!, 'SIGKILL');
    } catch {
      c.kill('SIGKILL');
    }
  }
});

// Not on Windows: the Mac app’s e2e tooling (ps, process groups).

describe.skipIf(process.platform === 'win32')('the machine-wide lock', () => {
  it('lets one run in and says who holds it to the next', () => {
    const file = path.join(tmp(), 'lock.json');
    expect(tryLock(run(), { file })).toEqual({ ok: true });
    // Another live process (our parent) asks.
    const second = tryLock(run({ pid: process.ppid, name: 'KLD-20' }), { file });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(waitingLine(second.holder)).toMatch(/^waiting for KLD-39's e2e/);
    releaseLock(process.pid, file);
    expect(readLock(file)).toBeUndefined();
  });
});

// Not on Windows: the Mac app’s e2e tooling (ps, process groups).

describe.skipIf(process.platform === 'win32')('a stale lock’s cleanup only stops what it can verify is its own', () => {
  const rows = [
    { pid: 501, pgid: 501, line: 'node /w/kld-39/node_modules/.bin/vite --port 14321 PWD=/w/kld-39/packages/mac KLAUD_E2E_RUN=r1' },
    { pid: 502, pgid: 502, line: '/Users/me/Library/Caches/ms-playwright/chromium/chrome-headless-shell PWD=/w/kld-39/packages/mac KLAUD_E2E_RUN=r1' },
    // The same tag under another worktree, a longer tag, and a pid reused by something else.
    { pid: 503, pgid: 503, line: 'node /w/kld-39-other/x.js KLAUD_E2E_RUN=r1' },
    { pid: 504, pgid: 504, line: 'node /w/kld-39/x.js KLAUD_E2E_RUN=r10' },
    { pid: 505, pgid: 505, line: '/usr/sbin/sshd -D' },
  ];
  it('tagged with its run id and under its worktree: nothing else', () => {
    expect(processesOf(run({ id: 'r1', worktree: '/w/kld-39' }), rows).map((p) => p.pid)).toEqual([501, 502]);
    expect(processesOf(run({ id: 'r1', worktree: undefined }), rows)).toEqual([]);
  });
});
