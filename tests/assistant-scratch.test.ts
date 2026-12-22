import { existsSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCRATCH_DIR, tidyScratch } from '../src/workspaces/scratch.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 4);
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-mac-scratch-'));

/** A file in the scratch folder, last written `daysAgo` before NOW. */
function put(dir: string, rel: string, daysAgo: number, body = 'x'): void {
  const file = path.join(dir, SCRATCH_DIR, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  const at = (NOW - daysAgo * DAY) / 1000;
  utimesSync(file, at, at);
}

/** Pretend Trash: the names put in it (the files stay where they are). */
function trashBin(): { readonly moved: string[]; readonly trash: (abs: string) => Promise<void> } {
  const moved: string[] = [];
  return { moved, trash: async (abs) => void moved.push(path.basename(abs)) };
}

/** Folders' own times are when they were made (now): only what's in them should count. */
function ageFolder(dir: string, rel: string, daysAgo: number): void {
  const at = (NOW - daysAgo * DAY) / 1000;
  utimesSync(path.join(dir, SCRATCH_DIR, rel), at, at);
}

describe('tidying a scratch folder (BLG-704)', () => {
  it('puts what nobody touched for a month in the Trash, and keeps the rest', async () => {
    const dir = tmp();
    put(dir, 'old-shot.png', 40);
    put(dir, 'fresh-log.txt', 2);
    put(dir, 'old-folder/a.json', 45);
    put(dir, 'old-folder/b/c.txt', 35);
    ageFolder(dir, 'old-folder/b', 35);
    ageFolder(dir, 'old-folder', 35);
    // A folder with one file still in use stays whole.
    put(dir, 'busy/old.png', 60);
    put(dir, 'busy/new.png', 1);
    ageFolder(dir, 'busy', 60);
    const bin = trashBin();
    expect(await tidyScratch(dir, { now: NOW, trash: bin.trash })).toEqual(['old-folder', 'old-shot.png']);
    expect(bin.moved).toEqual(['old-folder', 'old-shot.png']);
  });

  it('never deletes outright: what won’t go to the Trash stays for next time', async () => {
    const dir = tmp();
    put(dir, 'stuck.png', 90);
    const gone = await tidyScratch(dir, {
      now: NOW,
      trash: async () => {
        throw new Error('no Trash here');
      },
    });
    expect(gone).toEqual([]);
    expect(existsSync(path.join(dir, SCRATCH_DIR, 'stuck.png'))).toBe(true);
  });

  it('leaves a scratch folder that is a link to somewhere else alone, and copes with none at all', async () => {
    const outside = tmp();
    put(outside, 'old.png', 90);
    const dir = tmp();
    mkdirSync(path.join(dir, '.beluga'));
    symlinkSync(path.join(outside, SCRATCH_DIR), path.join(dir, SCRATCH_DIR));
    const bin = trashBin();
    expect(await tidyScratch(dir, { now: NOW, trash: bin.trash })).toEqual([]);
    expect(await tidyScratch(tmp(), { now: NOW, trash: bin.trash })).toEqual([]);
    expect(bin.moved).toEqual([]);
  });
});

