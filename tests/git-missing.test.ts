import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withDirOnPath } from '../src/workspaces/tools.js';

const where = vi.hoisted(() => ({ git: undefined as string | undefined }));
vi.mock('../src/workspaces/tools.js', async (original) => ({ ...(await original<typeof import('../src/workspaces/tools.js')>()), findTool: vi.fn((name: string) => (name === 'git' ? where.git : undefined)) }));

const dirs: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-git-missing-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('a computer without git', () => {
  it('says so, leaves no folder behind, and works once git is installed, with no restart', async () => {
    const real = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0]!.trim();
    vi.stubEnv('PATH', tmp());
    vi.resetModules();
    const { createProject } = await import('../src/workspaces/new-project.js');
    const { GitMissingError, git } = await import('../src/workspaces/git.js');
    const parent = path.join(tmp(), 'Projects');
    await expect(createProject('app', parent)).rejects.toBeInstanceOf(GitMissingError);
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
    // A folder that is gone fails with the same ENOENT: never "install Git".
    await expect(git(path.join(parent, 'gone'), ['status'])).rejects.not.toBeInstanceOf(GitMissingError);

    where.git = real;
    await expect(createProject('app', parent)).resolves.toBe(path.join(parent, 'app'));
  });

  it('finds Git for Windows where its installer puts it, off the PATH', async () => {
    const { findTool: find } = await vi.importActual<typeof import('../src/workspaces/tools.js')>('../src/workspaces/tools.js');
    const env = { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\k\\AppData\\Local' };
    for (const at of ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Users\\k\\AppData\\Local\\Programs\\Git\\cmd\\git.exe']) {
      expect(find('git', 'C:\\Windows', (f) => f === at, 'win32', '.EXE', env)).toBe(at);
    }
    // Windows spells it "Path": the same key grows, not a second one.
    expect(withDirOnPath({ Path: 'C:\\Windows' }, 'C:\\Git\\cmd', 'win32')).toEqual({ Path: 'C:\\Windows;C:\\Git\\cmd' });
  });
});
