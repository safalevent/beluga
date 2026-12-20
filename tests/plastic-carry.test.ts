import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CARRY_MAX_FILES } from '../src/workspaces/carried.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import { fakeCm, fakeShelve, verb } from './fake-cm.js';

/** B22-97: start_task's localChanges in a Plastic project go as a shelve of the main folder's pending files, applied where the task starts. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('a Plastic task started with the main folder’s pending changes, through a shelve', () => {
  it('takes more than the old 500 files from a main folder on an older changeset; a file changed on the branch since is refused by name', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plastic-carry-')));
    dirs.push(base);
    const root = path.join(base, 'game');
    mkdirSync(path.join(root, '.plastic'), { recursive: true });
    const REP = 'Cloud Repositories/game@team@example.com';
    const many = Array.from({ length: CARRY_MAX_FILES + 100 }, (_, i) => path.join('Assets', `f${i}.txt`));
    for (const rel of [...many, 'Changed.cs']) (mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }), writeFileSync(path.join(root, rel), `${rel}\n`));
    let changedPending = true;
    let taskDir = '';
    const shelve = fakeShelve(root, () => calls);
    const { cm, calls } = fakeCm((args, cwd) => {
      if (args[0] === 'shelveset') return shelve(args, cwd);
      // The main folder is on cs:7 (no branch in its header), /main is at cs:9, where Changed.cs changed.
      if (verb({ cwd, args }) === 'status --header') return cwd === root ? `cs:7@${REP} (head:9)\n` : `/main/beluga-the-task@${REP} (cs:9 - head)\n`;
      if (args[0] === 'status') return ['STATUS 7 game', ...(cwd === root ? [...many, ...(changedPending ? ['Changed.cs'] : [])].map((rel) => `CH ${path.join(root, rel)} False NO_MERGES`) : [])].join('\n');
      if (args[0] === 'find' && args[2] === 'where changesetid=7') return '/main\n';
      if (args[0] === 'find' && /branch='\/main' .*limit 1$/.test(args[2] ?? '')) return '9\n';
      if (args[0] === 'diff' && args[1] === 'cs:7' && args[2] === 'cs:9') return '"/Changed.cs"\n';
      if (verb({ cwd, args }) === 'workspace create') mkdirSync(path.join((taskDir = args[3]!), '.plastic'), { recursive: true });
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
    const id = mgr.list.find((p) => p.root === root)!.id;

    // cm would merge Changed.cs (its Mergetool window on a conflict): refused before anything is made.
    await expect(mgr.prepareCarry(id)).rejects.toThrow(/Changed\.cs changed on \/main since cs:7.*update the main folder from Plastic first/);
    expect(calls.some((c) => c.args[0] === 'shelveset')).toBe(false);

    changedPending = false;
    const carry = await mgr.prepareCarry(id);
    expect(carry.paths).toHaveLength(many.length);
    const task = await mgr.createWorktree(id, 'the task');
    expect(task.path).toBe(taskDir);
    await carry.lay(task.id);
    expect(readFileSync(path.join(task.path, many.at(-1)!), 'utf8')).toBe(`${many.at(-1)}\n`);
    // Shelved in the main folder, applied in the task's without a checkout, then deleted; nothing undone or checked in.
    const shelves = calls.filter((c) => c.args[0] === 'shelveset');
    expect(shelves.map((c) => [c.cwd, verb(c)])).toEqual([[root, 'shelveset create'], [task.path, 'shelveset apply'], [root, 'shelveset delete']]);
    expect(shelves[1]!.args).toEqual(['shelveset', 'apply', 'sh:4', '--dontcheckout']);
    expect(calls.filter((c) => ['undo', 'checkin'].includes(c.args[0]!))).toEqual([]);
    expect(existsSync(path.join(task.path, 'Changed.cs'))).toBe(false);
  });
});
