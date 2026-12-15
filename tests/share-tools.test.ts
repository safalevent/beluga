import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { type ShareFolderOps, shareRootProblem, shareToolsFor } from '../src/core/share-tools.js';
import type { MyShare } from '../src/core/store.js';

/** A session's shares in memory: shareFolder replaces the one at that folder, as Session does. */
function fakeOps(): ShareFolderOps & { shares: MyShare[] } {
  const ops = {
    shares: [] as MyShare[],
    myShares: () => ops.shares,
    shareFolder: vi.fn((dir: string, writable: boolean, only: readonly string[] | undefined, o: { sync?: boolean }) => {
      const rest = ops.shares.filter((s) => s.root !== dir);
      ops.shares = [...rest, { name: path.basename(dir), root: dir, ...(only ? { private: true, allowed: [...only] } : {}), ...(writable ? { writable: true } : {}), ...(o.sync ? { sync: true } : {}) }];
    }),
    unshareFolder: vi.fn((name: string) => {
      ops.shares = ops.shares.filter((s) => s.name !== name);
    }),
    people: () => [{ peerId: 'p-mia', name: 'Mia' }],
  };
  return ops;
}

let home: string;
let folder: string;
const savedHome = process.env.HOME;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'share-tools-'));
  folder = path.join(home, 'photos');
  mkdirSync(folder);
  mkdirSync(path.join(home, '.ssh'));
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe('share tools', () => {
  it('your own run shares, changes and stops at once, without asking', async () => {
    const ops = fakeOps();
    const confirm = vi.fn(async () => true);
    const tools = shareToolsFor(ops, { owner: true, confirm });
    await tools.share({ path: '~/photos', who: 'friends', friends: ['@mia'] });
    expect(ops.shareFolder).toHaveBeenLastCalledWith(folder, false, ['p-mia'], {});
    // A change keeps who sees it, and turns it synced.
    await tools.share({ path: folder, mode: 'synced' });
    expect(ops.shareFolder).toHaveBeenLastCalledWith(folder, false, ['p-mia'], { sync: true });
    expect(tools.list()).toContain('only Mia');
    await tools.stop('photos');
    expect(ops.shares).toEqual([]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("someone else's run changes nothing until you allow it", async () => {
    const ops = fakeOps();
    const confirm = vi.fn(async () => false);
    const tools = shareToolsFor(ops, { owner: false, confirm });
    await expect(tools.share({ path: folder })).rejects.toThrow(/Declined/);
    expect(ops.shareFolder).not.toHaveBeenCalled();
    confirm.mockResolvedValue(true);
    await tools.share({ path: folder, who: 'friends', friends: ['Mia'] });
    expect(ops.shares).toHaveLength(1);
    // It doesn't learn who else sees your folders.
    expect(tools.list()).not.toContain('Mia');
    confirm.mockResolvedValue(false);
    await expect(tools.stop(folder)).rejects.toThrow(/Declined/);
    expect(ops.unshareFolder).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it('refuses the home folder, the disk and secret folders', async () => {
    const tools = shareToolsFor(fakeOps(), { owner: true, confirm: async () => true });
    await expect(tools.share({ path: '~' })).rejects.toThrow(/home or disk/);
    await expect(tools.share({ path: '/' })).rejects.toThrow(/home or disk/);
    await expect(tools.share({ path: '~/.ssh' })).rejects.toThrow(/private/);
    expect(shareRootProblem(path.join(home, 'missing'))).toMatch(/doesn't exist/);
  });

  it('listing never asks; changing follows your approvals', () => {
    const ctx = { cwd: home, roots: [home], autoEdit: false };
    expect(decideTool('mcp__beluga_shares__share_list', {}, ctx)).toBe('allow');
    expect(decideTool('mcp__beluga_shares__share_folder', { path: folder }, ctx)).toBe('ask');
    expect(decideTool('mcp__beluga_shares__share_stop', { share: 'photos' }, ctx)).toBe('ask');
  });
});
