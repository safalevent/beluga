import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { folderSize, ownSize, walkSize } from '../src/workspaces/disk.js';

const KB = 1024;
const MB = 1024 ** 2;

describe('folderSize', () => {
  it('measures a real folder in bytes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-disk-'));
    writeFileSync(path.join(dir, 'blob'), Buffer.alloc(64 * KB, 1));
    const size = await folderSize(dir);
    expect(size).toBeGreaterThan(0);
    expect(size! % 1024).toBe(0);
    // At the lowest priority (BLG-407), the very number du gives. Windows has no du: walked in Node.
    if (process.platform === 'win32') expect(size).toBe(64 * KB);
    else expect(size).toBe(Number(/^(\d+)/.exec(execFileSync('du', ['-sk', dir]).toString())?.[1]) * 1024);
  });
});

describe('walkSize', () => {
  it('sums nested files, rounded up to whole KiB, without following symlinks', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-walk-'));
    mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(path.join(dir, 'top'), Buffer.alloc(KB + 1, 1)); // 2 KiB
    writeFileSync(path.join(dir, 'a', 'mid'), Buffer.alloc(3 * KB, 1)); // 3 KiB
    writeFileSync(path.join(dir, 'a', 'b', 'deep'), Buffer.alloc(10, 1)); // 1 KiB
    try {
      symlinkSync(path.join(dir, 'a'), path.join(dir, 'link'), 'junction');
    } catch {
      // No symlink rights here: the walk is tested without one.
    }
    expect(await walkSize(dir)).toBe(6 * KB);
  });

  it('answers with what it counted when the time budget is up', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-walk-slow-'));
    mkdirSync(path.join(dir, 'sub'));
    writeFileSync(path.join(dir, 'sub', 'f'), Buffer.alloc(KB, 1));
    expect(await walkSize(dir, 0)).toBe(0);
  });
});

describe('ownSize (an instant copy’s own space, BLG-1058)', () => {
  it('counts only what was changed or added since the copy was made, whole, and follows no links', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'own-size-'));
    const since = Date.now();
    const old = new Date(since - 60 * 60_000);
    // Cloned: as old as in the folder it came from.
    for (const f of ['a.bin', 'sub/b.bin']) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), Buffer.alloc(MB, 1));
      utimesSync(path.join(dir, f), old, old);
    }
    expect(await ownSize(dir, since)).toBe(0);
    // Written since: its own.
    writeFileSync(path.join(dir, 'sub', 'new.bin'), Buffer.alloc(MB, 2));
    writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(2 * MB, 3));
    symlinkSync(path.join(dir, 'sub'), path.join(dir, 'link'));
    const own = (await ownSize(dir, since))!;
    expect(own).toBeGreaterThanOrEqual(3 * MB);
    expect(own).toBeLessThan(3 * MB + 64 * KB);
    expect(await ownSize(path.join(dir, 'missing'), since)).toBeUndefined();
  });
});
