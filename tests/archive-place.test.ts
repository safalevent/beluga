import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isNeverSent } from '../src/core/shares.js';
import { driveArchives } from '../src/workspaces/archive-place.js';
import { readManifest } from '../src/workspaces/archive.js';

/** BLG-1882: a Dev Drive worktree's archive stays on its drive, as clones. The drive here is a folder that says it's one. */

vi.mock('../src/workspaces/leftovers.js', async (importReal) => ({ ...(await importReal<object>()), closeLeftovers: async () => ({ processes: 0 }) }));

const { WorkspaceManager } = await import('../src/workspaces/manager.js');
const { WorkspaceStore } = await import('../src/workspaces/store.js');

let base = '';
afterEach(() => rmSync(base, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

/** A project with one worktree holding work of every kind, its drive a folder; `dev`: whether that drive is a Dev Drive. */
async function setup(dev: boolean) {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-archive-place-')));
  const repo = path.join(base, 'app');
  const drive = path.join(base, 'e');
  mkdirSync(repo);
  mkdirSync(drive);
  sh(repo, 'init', '-b', 'main');
  sh(repo, 'config', 'user.email', 't@example.com');
  sh(repo, 'config', 'user.name', 'T');
  writeFileSync(path.join(repo, '.gitignore'), '.env\nlocal/\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-m', 'init');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [], projects: [repo], hidden: [] });
  const mgr = new WorkspaceManager(store);
  const kind = { dev };
  mgr.archiveDrive = { of: () => ({ dir: path.join(drive, '.beluga', 'archives'), drive }), isDev: async () => kind.dev, clones: async () => true };
  await mgr.refresh();
  const ws = await mgr.createWorktree(mgr.list.find((p) => p.root)!.id, 'fix', 'main');
  const work: Record<string, string> = { '.env': 'KEY=1\n', 'local/deep/data.db': 'rows', 'new.txt': 'uncommitted\n' };
  for (const [f, text] of Object.entries(work)) {
    mkdirSync(path.dirname(path.join(ws.path, f)), { recursive: true });
    writeFileSync(path.join(ws.path, f), text);
  }
  const back = (): Record<string, string> => Object.fromEntries(Object.keys(work).map((f) => [f, readFileSync(path.join(ws.path, f), 'utf8')]));
  return { mgr, ws, work, back, kind, drive, own: path.join(drive, '.beluga', 'archives'), main: store.archivesDir };
}
const names = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

describe('where an archive is kept', () => {
  it('only a worktree on another drive than Beluga’s has a place of its own, on Windows', () => {
    const main = 'C:\\Users\\me\\.beluga\\archives';
    expect(driveArchives('E:\\.beluga\\workspaces\\app\\fix', main, 'win32')).toEqual({ dir: 'E:\\.beluga\\archives', drive: 'E:\\' });
    expect(driveArchives('c:\\work\\fix', main, 'win32')).toBeUndefined();
    expect(driveArchives('\\\\nas\\work\\fix', main, 'win32')).toBeUndefined();
    expect(driveArchives('/home/me/fix', '/home/me/.beluga/archives', 'linux')).toBeUndefined();
  });

  it('nothing in a drive’s archives is ever sent to a friend, as in Beluga’s own folder', () => {
    if (process.platform !== 'win32') return;
    expect(isNeverSent('Q:\\.beluga\\archives\\x\\kept\\local\\data.db')).toBe(true);
    expect(isNeverSent('Q:\\.beluga\\workspaces\\app\\fix\\notes.md')).toBe(false);
  });

  it('on a Dev Drive: beside its worktrees, and it all comes back', async () => {
    const { mgr, ws, work, back, own, main } = await setup(true);
    await mgr.archive(ws.id);
    expect([names(own), names(main)]).toEqual([[ws.id], []]);
    // Linux's disks mostly don't clone: packed there, in the same place.
    if (process.platform === 'win32') {
      expect(readManifest(own, ws.id)).toMatchObject({ keptDir: 'kept' });
      expect(readFileSync(path.join(own, ws.id, 'kept', 'local', 'deep', 'data.db'), 'utf8')).toBe('rows');
    }
    await mgr.restore(ws.id);
    expect(back()).toEqual(work);
    expect(names(own)).toEqual([]);
  });

  it('on any other drive: Beluga’s own folder, as before; one made there still restores and deletes once its drive is a Dev Drive', async () => {
    const { mgr, ws, work, back, kind, own, main } = await setup(false);
    await mgr.archive(ws.id);
    expect([names(own), names(main)]).toEqual([[], [ws.id]]);
    kind.dev = true;
    await mgr.restore(ws.id);
    expect(back()).toEqual(work);
    kind.dev = false;
    await mgr.archive(ws.id);
    kind.dev = true;
    await mgr.remove(ws.id);
    expect([names(main), mgr.find(ws.id)]).toEqual([[], undefined]);
  });

  it('with the drive not connected: listed as away, never deleted or made again, and all there once it’s back', async () => {
    const { mgr, ws, work, back, drive, own } = await setup(true);
    await mgr.archive(ws.id);
    renameSync(drive, `${drive}-off`);
    await mgr.refresh();
    expect(mgr.find(ws.id)).toMatchObject({ archived: true, driveAway: drive });
    await expect(mgr.restore(ws.id)).rejects.toThrow(/isn’t connected/);
    await expect(mgr.remove(ws.id)).rejects.toThrow(/isn’t connected/);
    expect([existsSync(drive), existsSync(ws.path), mgr.find(ws.id)?.archived]).toEqual([false, false, true]);
    renameSync(`${drive}-off`, drive);
    await mgr.restore(ws.id);
    expect(back()).toEqual(work);
    await mgr.archive(ws.id);
    await mgr.remove(ws.id);
    expect(names(own)).toEqual([]);
  });
});
