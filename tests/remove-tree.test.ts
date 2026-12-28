import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeTree, restsBetweenFiles } from '../src/workspaces/remove-tree.js';

let base: string;
beforeEach(() => void (base = mkdtempSync(path.join(os.tmpdir(), 'beluga-remove-'))));
afterEach(() => rmSync(base, { recursive: true, force: true }));

function tree(name: string): string {
  const dir = path.join(base, name);
  for (let d = 0; d < 10; d++) {
    mkdirSync(path.join(dir, `package-${d}`, 'lib'), { recursive: true });
    for (let f = 0; f < 30; f++) writeFileSync(path.join(dir, `package-${d}`, 'lib', `${f}.js`), 'x');
  }
  return dir;
}

describe('removeTree', () => {
  it('deletes folders without asking anything of the file threads the engine reads through', async () => {
    const dirs = [tree('a'), tree('b')];
    let queued = 0;
    const look = setInterval(() => (queued = Math.max(queued, process.getActiveResourcesInfo().filter((r) => r.startsWith('FSReq')).length)), 1);
    await Promise.all(dirs.map(removeTree)).finally(() => clearInterval(look));
    expect(dirs.filter((d) => existsSync(d))).toEqual([]);
    expect(queued).toBeLessThan(10);
  });

  it('takes a link or a junction away, never what it leads to', async () => {
    const outside = path.join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'yours.txt'), 'yours');
    const dir = tree('a');
    symlinkSync(outside, path.join(dir, 'package-0', 'linked'), 'junction');
    const alone = path.join(base, 'alone');
    symlinkSync(outside, alone, 'junction');
    await removeTree(dir);
    await removeTree(alone);
    expect([dir, alone].filter((d) => existsSync(d))).toEqual([]);
    expect(readFileSync(path.join(outside, 'yours.txt'), 'utf8')).toBe('yours');
  });

  it('rests between files on Windows, but not on a Dev Drive', async () => {
    vi.stubEnv('BELUGA_DELETE_PRIORITY', 'low');
    const rests = (devDrive: boolean, platform: NodeJS.Platform) => restsBetweenFiles(base, async () => devDrive, platform);
    expect([await rests(false, 'win32'), await rests(true, 'win32'), await rests(false, 'linux')]).toEqual([true, false, false]);
    vi.unstubAllEnvs();
  });

  it('is fine with a folder that is not there', async () => {
    await expect(removeTree(path.join(base, 'none'))).resolves.toBeUndefined();
  });
});
