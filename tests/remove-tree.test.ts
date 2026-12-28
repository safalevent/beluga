import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeTree } from '../src/workspaces/remove-tree.js';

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
});
