import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cantSwitch, forgetTurn, hand, hasParked } from '../src/workspaces/turns-git.js';

/**
 * BLG-1068: the main folder changes hands between you and tasks, each on their own branch, with
 * uncommitted work parked and brought back exactly: what was staged staged, untracked files
 * untracked, ignored files never touched.
 */

let root: string;
const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
const write = (rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const read = (rel: string): string | undefined => (existsSync(path.join(root, rel)) ? readFileSync(path.join(root, rel), 'utf8') : undefined);
const branch = (): string => git('rev-parse', '--abbrev-ref', 'HEAD').trim();
const status = (): string => git('status', '--porcelain', '--untracked-files=all');
const you = { you: true } as const;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'turns-')));
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'Library/\n');
  write('a.txt', 'a\n');
  write('b.txt', 'b\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('switch', '-q', '-c', 'mine');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('turns in the main folder', () => {

  it('hands from one task to another, each finding its own work', async () => {
    await hand(root, { from: you, to: { task: 'a' }, branch: 'beluga/a', base: 'main' });
    write('a.txt', 'A\n');
    await hand(root, { from: { task: 'a' }, to: { task: 'b' }, branch: 'beluga/b', base: 'main' });
    expect(read('a.txt')).toBe('a\n');
    write('b.txt', 'B\n');
    await hand(root, { from: { task: 'b' }, to: { task: 'a' }, branch: 'beluga/a' });
    expect(read('a.txt')).toBe('A\n');
    expect(read('b.txt')).toBe('b\n');
    expect(status()).toBe(' M a.txt\n');
  });

  it('refuses to change hands mid-merge, changing nothing', async () => {
    git('switch', '-q', 'main');
    write('a.txt', 'main side\n');
    git('commit', '-qam', 'main side');
    git('switch', '-q', 'mine');
    write('a.txt', 'mine side\n');
    git('commit', '-qam', 'mine side');
    try {
      git('merge', 'main');
    } catch {
      // A conflict: the merge stops half-way.
    }
    expect(await cantSwitch(root)).toMatch(/merge is in progress/);
    const before = status();
    await expect(hand(root, { from: you, to: { task: 't' }, branch: 'beluga/t', base: 'main' })).rejects.toThrow(/can’t change hands/);
    expect(status()).toBe(before);
    expect(branch()).toBe('mine');
  });

  it('puts everything back as it was when a step fails after parking', async () => {
    write('b.txt', 'mine, uncommitted\n');
    // A task branch that can't be made: a base that doesn't exist.
    await expect(hand(root, { from: you, to: { task: 'x' }, branch: 'beluga/x', base: 'no-such-base' })).rejects.toThrow();
    expect(branch()).toBe('mine');
    expect(read('b.txt')).toBe('mine, uncommitted\n');
    expect(status()).toBe(' M b.txt\n');
  });

  it('forgets what a deleted task parked', async () => {
    await hand(root, { from: you, to: { task: 'gone' }, branch: 'beluga/gone', base: 'main' });
    write('x.txt', 'x');
    await hand(root, { from: { task: 'gone' }, to: you });
    expect(await hasParked(root, { task: 'gone' })).toBe(true);
    await forgetTurn(root, { task: 'gone' });
    expect(await hasParked(root, { task: 'gone' })).toBe(false);
  });
});
