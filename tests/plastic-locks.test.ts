import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCK_LIST, parseLocks, writeLockGate } from '../src/workspaces/plastic-locks.js';
import { fakeCm } from './fake-cm.js';

/** B22-94: a Plastic task's agent takes a lockable file's lock before it edits it, and never edits one a teammate holds. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const task = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-locks-'));
  dirs.push(d);
  for (const f of ['Assets/Main.unity', 'Assets/Hero.prefab', 'Assets/Enemy.cs', 'bin/world_cache.bin']) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), f);
  }
  return d;
};
// As cm 11 printed it on the lab (E7): rep|itemid|guid|date|dest|rev|holder branch|rev|status|user|workspace|path.
const LOCKS = [
  'Cloud Repositories/game|151|b946a5d2-ed92-4dfe-b8dd-f311f99fcc70|12/20/2026 01:22:20|/main|147|/main/ana-level|619|Locked|ana@example.com|ana-wk|/Assets/Main.unity',
  'Cloud Repositories/game|152|c946a5d2-ed92-4dfe-b8dd-f311f99fcc70|12/20/2026 01:22:20|/main|148|/main/bo-art|620|Retained|bo@example.com||/bin/world_cache.bin',
  'Cloud Repositories/game|153|d946a5d2-ed92-4dfe-b8dd-f311f99fcc70|12/20/2026 01:22:20|/main|149|/main/beluga-jump|621|Locked|me@example.com|w|/Assets/Hero.prefab',
].join('\r\n');
const edit = (file: string) => ({ file_path: file, old_string: 'a', new_string: 'b' });

describe('Plastic locks before an edit', () => {
  it('parses cm’s lock list, a path with the separator in it too', () => {
    expect(parseLocks(`${LOCKS}\r\nTotal: 3\r\nCloud Repositories/game|9|g|d|/main|1|/main/x|2|Locked|u|w|/a|b.bin`)).toEqual([
      { path: '/Assets/Main.unity', branch: '/main/ana-level', status: 'Locked', owner: 'ana@example.com' },
      { path: '/bin/world_cache.bin', branch: '/main/bo-art', status: 'Retained', owner: 'bo@example.com' },
      { path: '/Assets/Hero.prefab', branch: '/main/beluga-jump', status: 'Locked', owner: 'me@example.com' },
      { path: '/a|b.bin', branch: '/main/x', status: 'Locked', owner: 'u' },
    ]);
  });

  it('refuses an edit of a file a teammate holds, naming them and their branch, before anything is written', async () => {
    const dir = task();
    const { cm, calls } = fakeCm((args) => (args[0] === 'lock' ? LOCKS : ''));
    const gate = writeLockGate(cm, dir, '/main/beluga-jump');
    expect(await gate('Edit', edit(path.join(dir, 'Assets', 'Main.unity')))).toMatch(/Assets\/Main\.unity is locked in Plastic by ana@example\.com on \/main\/ana-level/);
    // A retained lock holds until its branch is merged.
    expect(await gate('Write', { file_path: path.join(dir, 'bin', 'world_cache.bin'), content: 'x' })).toMatch(/bo@example\.com on \/main\/bo-art \(retained until it is merged\)/);
    expect(calls.map((c) => c.args)).toEqual([LOCK_LIST]);
  });

  it('takes the lock of a lockable file with cm checkout, once; the task’s own lock is no refusal', async () => {
    const dir = task();
    const { cm, calls } = fakeCm((args) => (args[0] === 'lock' ? LOCKS : ''));
    const gate = writeLockGate(cm, dir, '/main/beluga-jump');
    expect(await gate('Edit', edit(path.join(dir, 'Assets', 'Hero.prefab')))).toBeUndefined();
    expect(await gate('Edit', edit(path.join(dir, 'Assets', 'Hero.prefab')))).toBeUndefined();
    expect(calls.map((c) => c.args)).toEqual([LOCK_LIST, ['checkout', path.join(dir, 'Assets', 'Hero.prefab')]]);
  });

  it('a checkout cm refuses for a lock is refused with cm’s words; a private file is not', async () => {
    const dir = task();
    writeFileSync(path.join(dir, 'Assets', 'New.prefab'), 'x');
    const { cm } = fakeCm((args) => {
      if (args[0] === 'lock') return '';
      if (args[1]!.endsWith('Hero.prefab')) throw new Error('The item /Assets/Hero.prefab is locked by ana@example.com.');
      throw new Error('The item is not in the workspace (private).');
    });
    const gate = writeLockGate(cm, dir, '/main/beluga-jump');
    expect(await gate('Edit', edit(path.join(dir, 'Assets', 'Hero.prefab')))).toMatch(/didn’t let this task take the lock.*locked by ana/);
    expect(await gate('Write', { file_path: path.join(dir, 'Assets', 'New.prefab'), content: 'y' })).toBeUndefined();
  });

  it('a file no lock rule covers: one lock list per run and no other cm call; other tools and other folders: none', async () => {
    const dir = task();
    const { cm, calls } = fakeCm((args) => (args[0] === 'lock' ? LOCKS : ''));
    const gate = writeLockGate(cm, dir, '/main/beluga-jump');
    for (let i = 0; i < 3; i++) expect(await gate('Edit', edit(path.join(dir, 'Assets', 'Enemy.cs')))).toBeUndefined();
    expect(await gate('Bash', { command: 'echo hi > Assets/Main.unity' })).toBeUndefined();
    expect(await gate('Write', { file_path: path.join(os.tmpdir(), 'elsewhere.bin'), content: 'x' })).toBeUndefined();
    expect(calls.map((c) => c.args)).toEqual([LOCK_LIST]);
  });
});
