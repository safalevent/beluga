import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sweepRunRoots } from '../scripts/test-temp-root.mjs';

let base: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'beluga-temp-root-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('a run keeps its temp files in its own folder', () => {
  it('the next run removes the folders of runs that died, and leaves live runs and other folders alone', () => {
    for (const name of ['beluga-run-111-aaaaaa', 'beluga-run-222-bbbbbb', 'beluga-test-old123', 'beluga-run-x-cccccc']) {
      mkdirSync(path.join(base, name, 'inside'), { recursive: true });
    }
    expect(sweepRunRoots(base, (pid: number) => pid === 222)).toEqual(['beluga-run-111-aaaaaa']);
    expect(readdirSync(base).sort()).toEqual(['beluga-run-222-bbbbbb', 'beluga-run-x-cccccc', 'beluga-test-old123']);
  });
});
