import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { sweepRunFiles, writeRunFile } from '../src/agent/runtime/claude/run-file.js';

it('files for a run: one left by a Beluga that crashed goes, one in use and anything else stays', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-run-file-'));
  const dir = path.join(home, 'terminal');
  mkdirSync(dir);
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const left = path.join(dir, `settings-${dead}-0b1c.json`);
  const other = path.join(dir, 'notes.json');
  for (const file of [left, other]) writeFileSync(file, '{}');
  const mine = writeRunFile('settings', { a: 1 }, home);
  sweepRunFiles(home);
  expect([left, other, mine.file].map((file) => existsSync(file))).toEqual([false, true, true]);
  expect(JSON.parse(readFileSync(mine.file, 'utf8'))).toEqual({ a: 1 });
  mine.remove();
  expect(existsSync(mine.file)).toBe(false);
  // No such folder: nothing to do.
  sweepRunFiles(path.join(home, 'none'));
});
