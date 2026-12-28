import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/**
 * BLG-1068: tasks take turns in a project's main folder, one at a time, each on its own branch;
 * your own work there is put aside and comes back exactly; deleting the one that has it passes it on.
 */

let base: string;
let root: string;
let mgr: WorkspaceManager;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' });
const write = (rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const branch = (): string => git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
const project = () => mgr.list.find((p) => p.root === root)!;
const ws = (id: string) => mgr.find(id)!;

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'turns-mgr-')));
  root = path.join(base, 'code', 'game');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  write('.gitignore', 'Library/\n');
  write('Assets/Player.cs', 'class Player {}\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'game');
  write('Library/imported.bin', 'engine cache\n');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
  mgr.setCopy(project().id, 'turns');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('turns in the main folder', () => {

  it('keeps the line across a restart', async () => {
    const a = await mgr.createTurnTask(project().id, 'one');
    await mgr.createTurnTask(project().id, 'two');
    await mgr.giveTurn(root, a.id);
    const again = new WorkspaceManager(new WorkspaceStore(path.join(base, 'home')));
    await again.refresh();
    expect(again.find(a.id)?.turnAt).toBe('holding');
    expect(again.turnLine(root).waiting).toHaveLength(1);
  });

  it('lands nothing on main while a task has the main folder', async () => {
    mgr.setCopy(project().id, 'full');
    const wt = await mgr.createWorktree(project().id, 'side', 'main', { landOnBase: true });
    writeFileSync(path.join(wt.path, 'side.txt'), 'side\n');
    mgr.setCopy(project().id, 'turns');
    const a = await mgr.createTurnTask(project().id, 'holder');
    await mgr.giveTurn(root, a.id);
    expect(await mgr.land(wt.id, 'side')).toMatchObject({ ok: false, reason: 'turn', holder: 'holder' });
    expect(branch()).toBe('beluga/holder');
  });

  it('won’t change hands mid-merge, and says why', async () => {
    const a = await mgr.createTurnTask(project().id, 'blocked');
    git(root, 'switch', '-q', '-c', 'other');
    write('Assets/Player.cs', 'class Player { other }\n');
    git(root, 'commit', '-qam', 'other');
    git(root, 'switch', '-q', 'main');
    write('Assets/Player.cs', 'class Player { main }\n');
    git(root, 'commit', '-qam', 'main');
    try {
      git(root, 'merge', 'other');
    } catch {
      // Conflict: the merge stops half-way.
    }
    await expect(mgr.giveTurn(root, a.id)).rejects.toThrow(/merge is in progress/);
    expect(ws(a.id).turnAt).toBe(1);
  });
});
