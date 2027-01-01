import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PluginsState } from '../src/plugins/model.js';
import { Plugins } from '../src/plugins/plugins.js';
import { waitFor } from './helpers.js';

/** New versions of a plugin that is a Git clone (docs/plugins.md, "Updates"): what git may do to its folder, and when. */

let root: string;
let author: string;
let dir: string;
let shown: PluginsState;
let plugins: Plugins;
let inUse: string | undefined;

const git = (at: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', ...args], { cwd: at, stdio: 'pipe', encoding: 'utf8' }).trim();
const head = (): string => git(dir, 'rev-parse', 'HEAD');
/** Its server says its version and what Beluga told it, and whether it is busy: while the file is there. */
const server = (says: string): string => `const fs = require('fs'); require('http').createServer((q, r) => r.end(q.url === '/busy' ? JSON.stringify({ busy: fs.existsSync(process.argv[3]) }) : '${says} ' + process.env.BELUGA_UPDATES)).listen(process.argv[2], '127.0.0.1')`;
const programs = [{ id: 'web', per: 'computer', busy: '/busy', command: [process.execPath, '${plugin}/server.cjs', '${port}', '${data}/busy'] }];
const release = (version: string, files: Readonly<Record<string, string>>, more: object = { programs }): string => {
  for (const [rel, text] of Object.entries({ ...files, 'beluga-plugin.json': JSON.stringify({ id: 'board', name: 'Board', version, ...more }) })) writeFileSync(path.join(author, rel), text);
  git(author, 'add', '-A');
  git(author, 'commit', '-qm', version);
  return git(author, 'rev-parse', 'HEAD');
};
const board = (): PluginsState['items'][number] => shown.items.find((p) => p.id === 'board')!;
const page = async (): Promise<string> => (await fetch(await plugins.startProgram('board', 'web'))).text();

beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plugin-updates-')));
  author = path.join(root, 'author');
  dir = path.join(root, 'board');
  inUse = undefined;
  mkdirSync(author);
  git(author, 'init', '-q', '-b', 'main');
  release('1.0.0', { 'server.cjs': server('one') });
  git(root, 'clone', '-q', author, dir);
  plugins = new Plugins({ home: path.join(root, 'home'), mine: path.join(root, 'mine'), show: (s) => (shown = s), project: () => undefined, inUse: async () => inUse });
  await plugins.start();
  await plugins.add(dir);
});
afterEach(async () => {
  await plugins.turnOff('board');
  plugins.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

it('waits while it is busy, asks before it does more, and takes back one that does not start', { timeout: 120_000 }, async () => {
  await plugins.allow('board', ['programs'], true);
  await plugins.update('board');
  expect(await page()).toBe('one 1');

  const busy = path.join(root, 'home/data/board/files/busy');
  writeFileSync(busy, '');
  const two = release('2.0.0', { 'server.cjs': server('two') });
  await plugins.update('board');
  expect(board().updates).toMatchObject({ on: true, state: 'waits' });
  rmSync(busy);
  inUse = 'a page has unsaved words.';
  await plugins.update('board');
  expect(board().updates).toMatchObject({ state: 'waits', text: expect.stringContaining('unsaved words') });
  expect(await page()).toBe('one 1');
  inUse = undefined;
  await plugins.update('board');
  expect(head()).toBe(two);
  // It ran, so it runs again by itself.
  expect(board().programs).toMatchObject([{ program: 'web', state: 'running' }]);
  expect(await page()).toBe('two 1');

  // More than you agreed to: the old one goes on, whole, until you say yes to exactly that.
  const three = release('3.0.0', { 'server.cjs': server('three') }, { programs, permissions: ['chats'] });
  await plugins.update('board');
  expect(board()).toMatchObject({ status: 'on', manifest: { version: '2.0.0' }, updates: { state: 'asks', next: { version: '3.0.0' } } });
  expect(head()).toBe(two);
  await expect(plugins.allow('board', ['programs'])).rejects.toThrow(/changed what it can do/);
  await plugins.allow('board', ['programs', 'chats']);
  await waitFor(() => head() === three && board().programs[0]?.state === 'running');
  expect(await page()).toBe('three 1');

  // One that stops as it starts: the version before it is back and runs, and only a newer one is tried.
  const four = release('4.0.0', { 'server.cjs': 'process.exit(3)' }, { programs, permissions: ['chats'] });
  await plugins.update('board');
  expect(head()).toBe(three);
  expect(await page()).toBe('three 1');
  expect(board()).toMatchObject({ status: 'on', updates: { state: 'failed', text: expect.stringContaining('4.0.0') } });
  await plugins.update('board');
  expect(head()).toBe(three);
  expect(JSON.parse(readFileSync(path.join(root, 'home/plugins.json'), 'utf8'))).toMatchObject({ items: [{ updates: { refused: { commit: four } } }] });
  const five = release('5.0.0', { 'server.cjs': server('five') }, { programs, permissions: ['chats'] });
  await plugins.update('board');
  expect(head()).toBe(five);
  expect(board().updates).toEqual({ on: true });
});

it('never touches a folder with work of yours, and nothing while the switch is off', { timeout: 60_000 }, async () => {
  const one = head();
  await plugins.allow('board', ['programs'], false);
  release('2.0.0', { 'server.cjs': server('two') });
  await plugins.update('board');
  expect(head()).toBe(one);
  expect(board().updates).toEqual({ on: false });
  // Turned off by you: a program that updates itself is told.
  expect(await page()).toBe('one 0');

  // A new file counts, and so does a commit.
  writeFileSync(path.join(dir, 'mine.txt'), 'mine');
  plugins.setUpdates('board', true);
  await plugins.update('board');
  expect(board().updates).toMatchObject({ on: true, state: 'left' });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'mine');
  const mine = head();
  await plugins.update('board');
  expect(board().updates).toMatchObject({ state: 'left' });
  expect(head()).toBe(mine);
});

it('runs no git in a folder that names commands, for a plugin that may run none', { timeout: 60_000 }, async () => {
  release('1.1.0', {}, {});
  git(dir, 'pull', '-q');
  await plugins.reload('board');
  const now = head();
  git(dir, 'config', 'core.fsmonitor', 'node -e process.exit(1)');
  await plugins.allow('board', [], true);
  release('2.0.0', {}, {});
  await plugins.update('board');
  expect(board().updates).toMatchObject({ state: 'left' });
  expect(head()).toBe(now);
  git(dir, 'config', '--unset', 'core.fsmonitor');
  await plugins.update('board');
  expect(board().manifest?.version).toBe('2.0.0');
});
