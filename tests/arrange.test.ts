import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' });

describe('arranging projects (manager)', () => {
  let base: string;
  let store: WorkspaceStore;
  let mgr: WorkspaceManager;
  const names = () => mgr.arrangement().projects.filter((p) => p.root).map((p) => p.name);
  const id = (name: string) => mgr.list.find((p) => p.name === name)!.id;

  beforeEach(async () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-arrange-')));
    for (const name of ['alpha', 'bravo', 'charlie', 'delta']) {
      const dir = path.join(base, 'code', name);
      mkdirSync(dir, { recursive: true });
      sh(dir, 'init', '-b', 'main');
      writeFileSync(path.join(dir, 'a.txt'), name);
      sh(dir, 'add', '.');
      sh(dir, 'commit', '-m', 'init');
    }
    store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
    mgr = new WorkspaceManager(store);
    await mgr.refresh();
  });

  it('a project taken out of its group (the old way) lands right after it once arranged', () => {
    mgr.setGroup(id('alpha'), 'Work');
    mgr.arrange({ group: 'Work' }, { before: { project: id('bravo') } });
    mgr.setGroup(id('charlie'), 'Work');
    mgr.setGroup(id('alpha'), undefined);
    expect(names()).toEqual(['charlie', 'alpha', 'bravo', 'delta']);
    // Its last project leaving the old way takes the group with it, as before.
    mgr.setGroup(id('charlie'), undefined);
    expect(mgr.groups).toEqual([]);
    expect(names()).toEqual(['charlie', 'alpha', 'bravo', 'delta']);
  });
});
