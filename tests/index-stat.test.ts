import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { adoptIndex, statUnder } from '../src/workspaces/index-stat.js';

/**
 * BLG-1051: a copy of a checkout takes its index over, made its own, so git trusts every file it
 * already knew instead of reading it again. Real git, plain copies (cp -p keeps modification times
 * to the nanosecond), every index format git writes.
 */

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
/**
 * cp -R -P -p. Windows has no cp, and there a plain copy (CopyFileW) keeps a file's time to the 100 ns
 * already; preserveTimestamps would set it again through utimes, rounded.
 */
const copy = (from: string, to: string): void => {
  if (process.platform === 'win32') cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  else execFileSync('cp', ['-R', '-P', '-p', from, to]);
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repo whose .bin files go through a clean filter that counts its runs (each one is git reading a file). */
function repo(init: readonly string[] = []): { root: string; log: string } {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'index-stat-')));
  dirs.push(base);
  const root = path.join(base, 'main');
  const log = path.join(base, 'filter.log');
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main', ...init);
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 'T');
  git(root, 'config', 'filter.count.clean', `sh -c 'printf x >> "${log}"; cat'`);
  writeFileSync(path.join(root, '.gitattributes'), '*.bin filter=count\n');
  mkdirSync(path.join(root, 'art', 'deep'), { recursive: true });
  for (let i = 0; i < 40; i++) writeFileSync(path.join(root, 'art', i % 2 ? 'deep' : '', `t${i}.bin`), `texture ${i}\n`.repeat(50));
  writeFileSync(path.join(root, 'README.md'), '# game\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'assets');
  return { root, log };
}

/** A worktree with no files, the main folder's files copied in, and the index taken over. */
async function copyOf(root: string, hashLen: 20 | 32 = 20) {
  const dir = path.join(path.dirname(root), `copy-${dirs.length}-${Math.random().toString(36).slice(2, 6)}`);
  git(root, 'worktree', 'add', '-q', '--no-checkout', '-b', path.basename(dir), dir, 'HEAD');
  // The index git just wrote is newer than the files: wait so the copy's files aren't "racily clean".
  const indexFile = path.join(root, git(root, 'rev-parse', '--git-path', 'index').trim());
  const index = readFileSync(indexFile);
  const writtenNs = statSync(indexFile, { bigint: true }).mtimeNs;
  for (const e of readdirSync(root).filter((n) => n !== '.git')) copy(path.join(root, e), path.join(dir, e));
  const result = await adoptIndex(index, { hashLen, writtenNs, stat: statUnder(dir) });
  return { dir, result };
}

const install = (dir: string, index: Buffer): void => writeFileSync(path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index').trim()), index);

/** Files written now share the index's second: step past it so they count as older than the index. */
const settle = async (root: string): Promise<void> => {
  await new Promise((r) => setTimeout(r, 1100));
  git(root, 'update-index', '--refresh');
  git(root, 'status', '--porcelain');
};

describe('adoptIndex', () => {

  it('marks files changed in the second the index was written for git to check', async () => {
    const { root } = repo();
    // No settle: the files and the index share their second.
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('keeps what was staged in the main folder', async () => {
    const { root } = repo();
    writeFileSync(path.join(root, 'README.md'), '# staged\n');
    git(root, 'add', 'README.md');
    await settle(root);
    const { dir, result } = await copyOf(root);
    if ('cant' in result) throw new Error(result.cant);
    install(dir, result.index);
    expect(git(dir, 'status', '--porcelain').trim()).toBe('M  README.md');
  });
});

