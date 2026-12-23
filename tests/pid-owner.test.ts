import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { elapsedMs, stillWriter, wrote } from '../src/core/pid-owner.js';
import { takeLock } from '../src/daemon/files.js';

/** A pid file left by a Beluga that ended, whose number another program has now (BLG-1771). */

const dir = mkdtempSync(path.join(tmpdir(), 'pid-owner-'));
const other = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
const gone = new Promise((resolve) => other.once('exit', resolve));
afterAll(async () => {
  other.kill('SIGKILL');
  await gone;
  rmSync(dir, { recursive: true, force: true });
});

describe('whose pid file it is', () => {
  it('counts only a process that ran before the file was written', () => {
    const at = 1_000_000;
    expect(wrote(at, { startedAt: at - 60_000, command: 'anything' })).toBe(true);
    // The widget that got 591 after a restart; and another home's Beluga that did.
    expect(wrote(at, { startedAt: at + 60_000, command: '/System/Applications/Home.app/…/HomeWidget' })).toBe(false);
    expect(wrote(at, { startedAt: at + 60_000, command: 'node cli.js daemon' })).toBe(false);
    // No start time: what it is decides. Nothing known: a running process is left alone.
    expect(wrote(at, { command: '/usr/bin/vim' })).toBe(false);
    expect(wrote(at, {})).toBe(true);
  });

  it('reads how long a process has run', () => {
    expect([elapsedMs('00:05'), elapsedMs('02:00:01'), elapsedMs(' 1-00:00:00'), elapsedMs('?')]).toEqual([5_000, 7_201_000, 86_400_000, undefined]);
  });

  it('asks this system about a real process, and a leftover lock is taken over', () => {
    const file = path.join(dir, 'daemon.lock');
    writeFileSync(file, String(other.pid));
    expect(stillWriter(other.pid!, file)).toBe(true);
    expect(takeLock(file)).toBe(false);
    const before = new Date(Date.now() - 3_600_000);
    utimesSync(file, before, before);
    expect(stillWriter(other.pid!, file)).toBe(false);
    expect(takeLock(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(String(process.pid));
  });
});
