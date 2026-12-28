import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { WorkspaceStore } from '../src/workspaces/store.js';

const at = (y: number, m: number, d: number, h = 12): number => new Date(y, m - 1, d, h).getTime();

describe('WorkspaceManager.addUsage', () => {
  it('remembers what each day added and when Claude last worked there', async () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-usage-days-')));
    const store = new WorkspaceStore(path.join(base, 'home'));
    store.saveConfig({ roots: [], projects: [], hidden: [] });
    const mgr = new WorkspaceManager(store);
    await mgr.refresh();
    const chat = await mgr.createChat('chats', 'ideas');
    const yesterday = at(2026, 10, 17);
    const today = at(2026, 10, 18);
    mgr.addUsage(chat.id, { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, cost: 0.05, session: 's1' }, yesterday);
    // The same conversation reports a running total: only the growth counts, on the day it happened.
    const u = mgr.addUsage(chat.id, { input: 1500, output: 300, cacheRead: 6000, cacheWrite: 300, cost: 0.08, session: 's1' }, today);
    expect(u?.days).toEqual({ '2026-10-17': { tokens: 1500, cost: 0.05 }, '2026-10-18': { tokens: 600, cost: expect.closeTo(0.03, 6) } });
    expect(u?.lastAt).toBe(today);
    expect(u).toMatchObject({ input: 1500, output: 300, runs: 2 });
  });
});
