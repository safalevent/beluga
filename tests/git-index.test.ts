import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { unmergedFiles } from '../src/workspaces/git-index.js';

it.each([2, 4])('finds the files a stopped merge left with conflicts, as git does (index version %i)', (version) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'git-index-'));
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', `index.version=${version}`, ...args], { cwd: dir, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const write = (text: string): void => {
    for (const f of ['src/a.ts', 'src/a-longer-name.ts', 'ışık.txt']) writeFileSync(path.join(dir, f), text);
  };
  mkdirSync(path.join(dir, 'src'));
  git('init', '-q', '-b', 'main');
  for (const f of ['src/clean.ts', 'z.txt', 'src/deep.ts']) writeFileSync(path.join(dir, f), f);
  write('one\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  git('switch', '-qc', 'other');
  write('two\n');
  git('commit', '-qam', 'two');
  git('switch', '-q', 'main');
  write('three\n');
  git('commit', '-qam', 'three');
  expect(unmergedFiles(path.join(dir, '.git')).size).toBe(0);
  expect(() => git('merge', 'other')).toThrow();
  const said = git('diff', '--name-only', '-z', '--diff-filter=U').split('\0').filter(Boolean);
  expect(said).toHaveLength(3);
  expect([...unmergedFiles(path.join(dir, '.git'))].sort()).toEqual(said.sort());
  rmSync(dir, { recursive: true, force: true });
});
