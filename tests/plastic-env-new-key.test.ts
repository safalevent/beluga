import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm } from './fake-cm.js';

/** B22-66: a key a Plastic task adds to its .env reaches the main folder by itself only when Plastic ignores that file. */

const REP = 'Cloud Repositories/game@team@example.com';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function taskWithNewKey(ignored: boolean) {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-env-key-')));
  dirs.push(base);
  const root = path.join(base, 'code', 'game');
  mkdirSync(path.join(root, '.plastic'), { recursive: true });
  writeFileSync(path.join(root, '.env'), 'A=1\n');
  const { cm } = fakeCm((args, cwd) => {
    if (args[0] === 'status' && args[1] === '--header') return cwd === root ? `/main@${REP} (cs:7 - head)\n` : `/main/beluga-the-task@${REP} (cs:7 - head)\n`;
    if (args[0] === 'status' && args[1] === '--ignored') return ignored ? `IG ${path.join(cwd, '.env')} False\n` : '';
    if (args[0] === 'status') return 'STATUS 7 game\n';
    if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
    return '';
  });
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [], hidden: [] });
  const mgr = new WorkspaceManager(store);
  mgr.cm = cm;
  mgr.plasticIgnore = path.join(base, 'ignore.conf');
  mgr.plasticClone = { can: async () => ({ ok: false }), copy: async () => ({ ok: false }) } as unknown as typeof mgr.plasticClone;
  mgr.addProject(root);
  await mgr.refresh();
  const task = await mgr.createWorktree(mgr.list.find((p) => p.root === root)!.id, 'the task');
  writeFileSync(path.join(task.path, '.env'), 'A=1\nNEW=2\n');
  return { root, added: await mgr.applyNewEnvKeys(task.id), changes: await mgr.envChanges(task.id) };
}

describe('a Plastic task adds a key to its .env (B22-66)', () => {
  it('a checked-in .env is your pending change: nothing is written, the key waits for Copy to Main Folder', async () => {
    const { root, added, changes } = await taskWithNewKey(false);
    expect(added).toEqual([]);
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('A=1\n');
    expect(changes.find((c) => c.file === '.env')?.added).toEqual(['NEW']);
  });

  it('an .env Plastic ignores takes the new key, as before', async () => {
    const { root, added } = await taskWithNewKey(true);
    expect(added).toEqual([{ file: '.env', keys: ['NEW'] }]);
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toMatch(/NEW=2/);
  });
});
