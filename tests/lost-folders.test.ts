import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { lostFolders, stillLost } from '../src/workspaces/lost-folders.js';

let base: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-lost-')));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const make = (...at: string[]): string => {
  const dir = path.join(base, ...at);
  mkdirSync(dir, { recursive: true });
  return dir;
};

it('lists only folders nobody can still want: no record, no git near the top, no link, not changed lately', async () => {
  const lost = make('workspaces', 'app-1', 'lost');
  writeFileSync(path.join(lost, 'a.txt'), 'x');
  const chat = make('chats', 'chat-gone');
  const known = make('workspaces', 'app-1', 'known');
  // A worktree of a project taken out of Beluga, a repository an agent made in a chat, a chat with a listed worktree in it.
  writeFileSync(path.join(make('workspaces', 'app-1', 'other-project'), '.git'), 'gitdir: /elsewhere');
  make('chats', 'chat-with-repo', 'work', 'tool', '.git');
  const inside = make('chats', 'chat-with-worktree', 'wt');
  make('workspaces', 'app-1', '.old.removing-1');
  symlinkSync(known, path.join(base, 'workspaces', 'app-1', 'link'), 'junction');

  const where = { worktrees: path.join(base, 'workspaces'), chats: path.join(base, 'chats'), known: [known, inside] };
  const later = Date.now() + 2 * 86_400_000;
  expect((await lostFolders(where, later)).map((f) => f.path).sort()).toEqual([chat, lost].sort());
  // Just made: it may be on its way.
  expect(await lostFolders(where)).toEqual([]);
  // Removing asks again: a folder that isn't lost, or never was, is not touched.
  expect(await stillLost(where, [lost, known, base, '/'], later)).toEqual([lost]);
});
