import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';
import { folderSize, ownSize } from '../src/workspaces/disk.js';
import { addInstantWorktree } from '../src/workspaces/instant-worktree.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { sameLockfiles } from '../src/workspaces/scripts.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

/**
 * BLG-1051: a worktree made as an instant copy of the main folder (or of the worktree it forks).
 * Needs a disk that clones (APFS on a Mac, btrfs/XFS on Linux): skipped elsewhere.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
const probe = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-probe-')));
const clones = (await canClone(probe, path.join(probe, 'home', 'workspaces'))).ok;
rmSync(probe, { recursive: true, force: true });

let base: string;
let root: string;
let log: string;
let mgr: WorkspaceManager;
const runs = (): number => (existsSync(log) ? readFileSync(log, 'utf8').length : 0);
const write = (rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'instant-')));
  root = path.join(base, 'code', 'game');
  log = path.join(base, 'filter.log');
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 'T');
  git(root, 'config', 'filter.count.clean', `sh -c 'printf x >> "${log}"; cat'`);
  write('.gitattributes', '*.bin filter=count\n');
  write('.gitignore', 'Library/\nTemp/\nLogs/\n.env\nbuild/\n.venv/\n');
  write('ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.1f1\n');
  for (let i = 0; i < 30; i++) write(`Assets/Art/t${i}.bin`, `texture ${i}\n`.repeat(100));
  write('Assets/Player.cs', 'class Player {}\n');
  write('package-lock.json', '{"lockfileVersion":3}\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'game');
  git(root, 'branch', 'next');
  // What git ignores, made by the engine and the tools: comes along.
  write('Library/ArtifactDB', 'imported assets\n');
  write('.env', 'KEY=1\n');
  // What only means the editor has it open, and a build that names this folder: left out.
  write('Temp/UnityLockfile', '');
  write('Logs/Editor.log', 'log\n');
  write('build/CMakeCache.txt', `CMAKE_HOME_DIRECTORY:INTERNAL=${root}\n`);
  // A Python venv runs (and installs into) the folder it was made in: it's made again, never copied.
  write('.venv/pyvenv.cfg', 'home = /usr/bin\n');
  write('.venv/bin/pip', `#!${root}/.venv/bin/python3\n`);
  // Other tools' worktrees, kept out of git (Claude Code's sub-agents, another tool's .worktrees): other checkouts, never copied.
  for (const rel of ['.claude/worktrees/agent-1', '.worktrees/feature']) {
    write(`${rel}/.git`, `gitdir: ${root}/.git/worktrees/${path.basename(rel)}\n`);
    write(`${rel}/node_modules/big.js`, 'x\n');
  }
  writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.claude/worktrees/\n.worktrees/\n');
  await new Promise((r) => setTimeout(r, 1100));
  git(root, 'status', '--porcelain');
  const store = new WorkspaceStore(path.join(base, 'home'));
  store.saveConfig({ roots: [path.join(base, 'code')], projects: [], hidden: [] });
  mgr = new WorkspaceManager(store);
  await mgr.refresh();
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const project = () => mgr.list.find((p) => p.root === root)!;

describe.skipIf(!clones)('instant copies', () => {
  it('copies the main folder with its caches in an instant: what git ignores comes along, git reads nothing again', async () => {
    mgr.setCopy(project().id, 'cached');
    // Uncommitted work in the main folder is the main folder's, never a new task's.
    write('Assets/Player.cs', 'class Player { edited in main }\n');
    write('Assets/Untracked.cs', 'new in main\n');
    const before = runs();
    const ws = await mgr.createWorktree(project().id, 'level-two', 'main');
    expect(ws.copy).toBe('cached');
    expect(readFileSync(path.join(ws.path, 'Library', 'ArtifactDB'), 'utf8')).toBe('imported assets\n');
    expect(readFileSync(path.join(ws.path, '.env'), 'utf8')).toBe('KEY=1\n');
    expect(existsSync(path.join(ws.path, 'Temp'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'Logs'))).toBe(false);
    expect(existsSync(path.join(ws.path, 'build'))).toBe(false);
    expect(existsSync(path.join(ws.path, '.venv'))).toBe(false);
    expect(existsSync(path.join(ws.path, '.claude', 'worktrees', 'agent-1'))).toBe(false);
    expect(existsSync(path.join(ws.path, '.worktrees', 'feature'))).toBe(false);
    expect(readFileSync(path.join(ws.path, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player {}\n');
    expect(existsSync(path.join(ws.path, 'Assets', 'Untracked.cs'))).toBe(false);
    expect(git(ws.path, 'status', '--porcelain')).toBe('');
    expect(git(ws.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(ws.branch);
    expect(runs()).toBe(before);
    // The main folder is as it was.
    expect(git(root, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M Assets/Player.cs', '?? Assets/Untracked.cs']);
  });

  it('makes a clean instant copy: exactly what a full checkout has, plus env files, nothing else of the main folder', async () => {
    mgr.setCopy(project().id, 'instant');
    write('Assets/Untracked.cs', 'new in main\n');
    // Ignored inside a tracked folder, and a file tracked inside an ignored one (added with --force).
    write('Assets/Art/preview.png.tmp', 'x');
    write('.gitignore', 'Library/\nTemp/\nLogs/\n.env\nbuild/\n.venv/\n*.tmp\n');
    write('Library/keep.txt', 'tracked though ignored\n');
    git(root, 'add', '.gitignore');
    git(root, 'add', '-f', 'Library/keep.txt');
    git(root, 'commit', '-q', '-m', 'keep');
    const before = runs();
    const ws = await mgr.createWorktree(project().id, 'clean-one', 'main');
    expect(ws.copy).toBe('instant');
    expect(git(ws.path, 'status', '--porcelain')).toBe('');
    // Nothing read again for the instant copy (a full checkout reads what it wrote in the same second).
    expect(runs()).toBe(before);
    const full = await mgr.createWorktree(project().id, 'full-one', 'main', { copy: 'full' });
    const files = (dir: string) => execFileSync('find', ['.', '-path', './.git', '-prune', '-o', '-type', 'f', '-print'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
    expect(files(ws.path)).toEqual(files(full.path));
    expect(files(ws.path)).toContain('./Library/keep.txt');
    expect(files(ws.path)).toContain('./.env');
    expect(existsSync(path.join(ws.path, 'Library', 'ArtifactDB'))).toBe(false);
  });

  it('counts only its own space: next to nothing at first, then what is written in it (BLG-1058)', async () => {
    mgr.setCopy(project().id, 'cached');
    write('Library/Big.bin', Buffer.alloc(4 * 1024 * 1024, 7) as unknown as string);
    const ws = await mgr.createWorktree(project().id, 'measured', 'main');
    expect(ws.copy).toBe('cached');
    expect(ws.copiedAt).toBeGreaterThan(0);
    const whole = (await folderSize(ws.path))!;
    const own = (await ownSize(ws.path, ws.copiedAt!))!;
    expect(whole).toBeGreaterThan(4 * 1024 * 1024);
    expect(own).toBeLessThan(256 * 1024);
    writeFileSync(path.join(ws.path, 'Library', 'New.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
    expect((await ownSize(ws.path, ws.copiedAt!))!).toBeGreaterThanOrEqual(2 * 1024 * 1024);
  });

  it('starts from its base when the main folder is on something else', async () => {
    mgr.setCopy(project().id, 'instant');
    git(root, 'checkout', '-q', 'next');
    write('Assets/Next.cs', 'only on next\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'next');
    const ws = await mgr.createWorktree(project().id, 'from-main', 'main');
    expect(ws.copy).toBe('instant');
    expect(existsSync(path.join(ws.path, 'Assets', 'Next.cs'))).toBe(false);
    expect(git(ws.path, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'main'));
    expect(git(ws.path, 'status', '--porcelain')).toBe('');
  });

  it('makes several at once from the same main folder, each its own', async () => {
    mgr.setCopy(project().id, 'instant');
    const made = await Promise.all(['one', 'two', 'three'].map((n) => mgr.createWorktree(project().id, n, 'main')));
    expect(new Set(made.map((w) => w.path)).size).toBe(3);
    for (const ws of made) {
      expect(ws.copy).toBe('instant');
      expect(git(ws.path, 'status', '--porcelain')).toBe('');
    }
    writeFileSync(path.join(made[0]!.path, 'Assets', 'Player.cs'), 'mine\n');
    expect(readFileSync(path.join(made[1]!.path, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player {}\n');
    expect(readFileSync(path.join(root, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player {}\n');
  });

  it('forks a worktree whole: staged, uncommitted, untracked and ignored, the source untouched', async () => {
    mgr.setCopy(project().id, 'cached');
    const src = await mgr.createWorktree(project().id, 'src', 'main');
    writeFileSync(path.join(src.path, 'Assets', 'Player.cs'), 'staged\n');
    git(src.path, 'add', 'Assets/Player.cs');
    writeFileSync(path.join(src.path, 'README.md'), 'uncommitted\n');
    writeFileSync(path.join(src.path, 'Assets', 'New.cs'), 'untracked\n');
    writeFileSync(path.join(src.path, 'Library', 'Cache'), 'ignored\n');
    await mgr.refresh();
    const statusBefore = git(src.path, 'status', '--porcelain');
    const fork = await mgr.fork(src.id, 'fork');
    expect(fork.copy).toBe('cached');
    expect(git(fork.path, 'status', '--porcelain')).toBe(statusBefore);
    expect(readFileSync(path.join(fork.path, 'Library', 'Cache'), 'utf8')).toBe('ignored\n');
    expect(git(fork.path, 'rev-parse', 'HEAD')).toBe(git(src.path, 'rev-parse', 'HEAD'));
    expect(git(src.path, 'status', '--porcelain')).toBe(statusBefore);
  });

  it('makes a full copy when asked for this one, or when the project has submodules', async () => {
    mgr.setCopy(project().id, 'instant');
    const full = await mgr.createWorktree(project().id, 'plain', 'main', { copy: 'full' });
    expect(full.copy).toBeUndefined();
    expect(existsSync(path.join(full.path, 'Library'))).toBe(false);
    write('.gitmodules', '');
    expect((await mgr.copyChoice(project().id)).use).toBe('full');
    expect((await mgr.createWorktree(project().id, 'subs', 'main')).copy).toBeUndefined();
  });

  it('never reaches through a symlinked node_modules, keeps tracked folders a build would leave out, and unhooks nested worktrees', async () => {
    mgr.setCopy(project().id, 'cached');
    // node_modules is a link to a shared store outside the project, with a cache in it.
    const store = path.join(base, 'store');
    write('../../store/.cache/keep.txt', 'shared');
    symlinkSync(store, path.join(root, 'node_modules'));
    // A committed folder that looks like a venv (a test fixture): tracked, so it's never left out.
    write('tests/fixtures/env/pyvenv.cfg', 'home = /usr/bin\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'fixture');
    await mgr.refresh();
    const src = await mgr.createWorktree(project().id, 'carrier', 'main');
    expect(src.copy).toBe('cached');
    expect(readFileSync(path.join(store, '.cache', 'keep.txt'), 'utf8')).toBe('shared');
    expect(readFileSync(path.join(src.path, 'tests', 'fixtures', 'env', 'pyvenv.cfg'), 'utf8')).toBe('home = /usr/bin\n');
    // A worktree of another repository nested in it (untracked, so a fork carries it): its .git file points outside.
    mkdirSync(path.join(src.path, 'tools', 'other'), { recursive: true });
    writeFileSync(path.join(src.path, 'tools', 'other', '.git'), `gitdir: ${base}/elsewhere/.git/worktrees/other\n`);
    writeFileSync(path.join(src.path, 'tools', 'other', 'x.txt'), 'x');
    await mgr.refresh();
    const fork = await mgr.fork(src.id, 'carrier-fork');
    expect(fork.copy).toBe('cached');
    expect(existsSync(path.join(fork.path, 'tests', 'fixtures', 'env', 'pyvenv.cfg'))).toBe(true);
    expect(existsSync(path.join(fork.path, 'tools', 'other', '.git'))).toBe(false);
    expect(readFileSync(path.join(fork.path, 'tools', 'other', 'x.txt'), 'utf8')).toBe('x');
    // The source keeps its own.
    expect(existsSync(path.join(src.path, 'tools', 'other', '.git'))).toBe(true);
  });

  it('gives up cleanly and says why, leaving no worktree or branch behind', async () => {
    const dir = path.join(base, 'home', 'workspaces', 'nope');
    const made = await addInstantWorktree({ repo: root, dir, add: ['-b', 'beluga/nope', dir, 'main'], newBranch: 'beluga/nope', source: path.join(base, 'not-a-checkout'), exact: false }).catch((e: Error) => ({ made: false as const, why: e.message }));
    expect(made.made).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect(git(root, 'branch', '--list', 'beluga/nope')).toBe('');
  });
});

describe('copy choice', () => {
  it('is Automatic, yours, or the team’s in beluga.json, and says why', async () => {
    const id = project().id;
    const auto = await mgr.copyChoice(id);
    expect(auto).toMatchObject({ mode: 'auto', source: 'default', use: 'full' });
    expect(auto.why).toMatch(/is quick to check out|can’t|isn’t|another disk/);
    mgr.setCopy(id, 'full');
    expect(await mgr.copyChoice(id)).toMatchObject({ mode: 'full', source: 'yours' });
    mgr.setCopy(id, 'instant', { inRepo: true });
    expect(JSON.parse(readFileSync(path.join(root, 'beluga.json'), 'utf8'))).toEqual({ worktreeCopy: 'instant' });
    expect(await mgr.copyChoice(id)).toMatchObject({ mode: 'instant', source: 'beluga.json' });
    mgr.setCopy(id, 'auto', { inRepo: true });
    expect(JSON.parse(readFileSync(path.join(root, 'beluga.json'), 'utf8'))).toEqual({});
    // One that isn't JSON is never written over.
    writeFileSync(path.join(root, 'beluga.json'), '{ "scripts": { "setup": "npm ci" }, }\n');
    expect(() => mgr.setCopy(id, 'full', { inRepo: true })).toThrow(/beluga.json isn’t valid JSON, so it wasn’t changed/);
    expect(readFileSync(path.join(root, 'beluga.json'), 'utf8')).toBe('{ "scripts": { "setup": "npm ci" }, }\n');
    expect((await mgr.copyChoice(id)).mode).toBe('auto');
  });
});

describe('sameLockfiles', () => {
  it('says whether an instant copy needs its setup run', () => {
    const a = path.join(base, 'a');
    const b = path.join(base, 'b');
    for (const d of [a, b]) mkdirSync(path.join(d, 'packages', 'web'), { recursive: true });
    writeFileSync(path.join(a, 'package-lock.json'), '1');
    writeFileSync(path.join(b, 'package-lock.json'), '1');
    writeFileSync(path.join(a, 'packages', 'web', 'yarn.lock'), 'x');
    writeFileSync(path.join(b, 'packages', 'web', 'yarn.lock'), 'x');
    expect(sameLockfiles(a, b)).toBe(true);
    writeFileSync(path.join(b, 'packages', 'web', 'yarn.lock'), 'y');
    expect(sameLockfiles(a, b)).toBe(false);
  });
});
