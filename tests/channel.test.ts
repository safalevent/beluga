import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { asBelugaLink, belugaChannel, homeName, linkScheme } from '../src/core/channel.js';
import { belugaHome } from '../src/core/home.js';
import { inviteLink, parseJoinTicket } from '../src/factory/invites.js';

const saved = { channel: process.env.BELUGA_CHANNEL, home: process.env.BELUGA_HOME };
afterEach(() => {
  for (const [k, v] of [['BELUGA_CHANNEL', saved.channel], ['BELUGA_HOME', saved.home]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const ID = 'a'.repeat(64);

describe('Beluga Pre beside Beluga', () => {
  it('has its own home, links and names', () => {
    expect(belugaChannel({ BELUGA_CHANNEL: 'pre' })).toBe('pre');
    expect(belugaChannel({})).toBe('stable');
    expect(homeName('pre')).toBe('.beluga-pre');
    expect(linkScheme('pre')).toBe('beluga-pre://');
    delete process.env.BELUGA_HOME;
    process.env.BELUGA_CHANNEL = 'pre';
    expect(belugaHome()).toBe(path.join(os.homedir(), '.beluga-pre'));
  });

  it('makes invites with its own scheme, and either channel’s invite reads the same', () => {
    process.env.BELUGA_CHANNEL = 'pre';
    const link = inviteLink(ID, 'tok_en-1234567890ab');
    expect(link).toBe(`beluga-pre://factory#${ID}.tok_en-1234567890ab`);
    expect(asBelugaLink(link)).toBe(`beluga://factory#${ID}.tok_en-1234567890ab`);
    expect(parseJoinTicket(link)).toEqual({ via: 'link', factory: ID, token: 'tok_en-1234567890ab' });
    delete process.env.BELUGA_CHANNEL;
    expect(inviteLink(ID, 'tok_en-1234567890ab')).toBe(`beluga://factory#${ID}.tok_en-1234567890ab`);
  });
});

describe('worktrees of the other channel', () => {
  it('are that app’s, so neither app lists the other’s', async () => {
    const { inOtherChannel, otherChannelHomes } = await import('../src/core/channel.js');
    const user = path.resolve('/Users/k');
    const pre = otherChannelHomes('pre', user);
    expect(inOtherChannel(path.join(user, '.beluga/workspaces/beluga-1/task'), pre)).toBe(true);
    expect(inOtherChannel(path.join(user, '.beluga-pre/workspaces/beluga-1/task'), pre)).toBe(false);
    expect(inOtherChannel(path.join(user, 'Projects/beluga-wt'), pre)).toBe(false);
    const stable = otherChannelHomes('stable', user);
    expect(inOtherChannel(path.join(user, '.beluga-pre/workspaces/x'), stable)).toBe(true);
    expect(inOtherChannel(path.join(user, '.beluga/workspaces/x'), stable)).toBe(false);
    expect(inOtherChannel(path.join(user, '.beluga-dev-builds/some-worktree/workspaces/x'), stable)).toBe(true);
    // As git on Windows writes a worktree's path.
    const windows = ['C:\\Users\\k\\.beluga'];
    expect(inOtherChannel('C:/Users/k/.beluga/workspaces/beluga-1/task', windows)).toBe(true);
    expect(inOtherChannel('C:/Users/k/.beluga-pre/workspaces/beluga-1/task', windows)).toBe(false);
    // Worktrees of a project on another drive.
    expect(inOtherChannel('E:/.beluga/workspaces/beluga-1/task', windows)).toBe(true);
    expect(inOtherChannel('E:/.beluga-pre/workspaces/beluga-1/task', windows)).toBe(false);
  });
});

describe('Beluga Pre scanning a project Beluga also works in', () => {
  it('lists none of Beluga’s worktrees, and still a worktree made by hand', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = await import('node:fs');
    const { WorkspaceManager } = await import('../src/workspaces/manager.js');
    const { WorkspaceStore } = await import('../src/workspaces/store.js');
    const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=T', ...args], { cwd, stdio: 'pipe' });
    const user = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-channel-')));
    const code = path.join(user, 'Projects');
    const repo = path.join(code, 'app');
    mkdirSync(repo, { recursive: true });
    sh(repo, 'init', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    sh(repo, 'add', '.');
    sh(repo, 'commit', '-m', 'init');
    sh(repo, 'worktree', 'add', '-b', 'mains-task', path.join(user, '.beluga', 'workspaces', 'app-1', 'task'));
    sh(repo, 'worktree', 'add', '-b', 'by-hand', path.join(user, 'elsewhere', 'by-hand'));
    // os.homedir() reads HOME, and USERPROFILE on Windows.
    const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: user, USERPROFILE: user });
    process.env.BELUGA_CHANNEL = 'pre';
    try {
      const store = new WorkspaceStore(path.join(user, '.beluga-pre'));
      store.saveConfig({ roots: [code], projects: [], hidden: [] });
      const mgr = new WorkspaceManager(store);
      await mgr.refresh();
      const trees = mgr.list.find((p) => p.root)?.workspaces.filter((w) => w.kind === 'worktree').map((w) => w.branch);
      expect(trees).toEqual(['by-hand']);
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 60_000);
});
