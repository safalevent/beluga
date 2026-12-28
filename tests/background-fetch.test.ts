import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from './helpers.js';
import { followBranch } from '../src/workspaces/plastic-tasks.js';

/**
 * Beluga's own fetches of each project (#479): every 15 minutes unless you choose otherwise in
 * Settings › Workspaces, slower, or never (a vault that asks for your SSH key each time it's used
 * then stays quiet). Fetch and Update main still fetch when you click them.
 */

const fetched: string[] = [];
vi.mock('../src/workspaces/sync.js', async (original) => ({
  ...(await original<typeof import('../src/workspaces/sync.js')>()),
  fetchRemote: vi.fn(async (root: string) => {
    fetched.push(root);
    return { ok: true };
  }),
}));

const { MainSync } = await import('../src/core/main-sync.js');

const MIN = 60_000;
/** A real-looking clock (time 0 would read as "fetched just now"). */
const T0 = Date.UTC(2026, 10, 12);
const project = { id: 'p1', root: '/code/app', base: 'origin/main', sync: { upstream: 'origin/main', remote: 'origin' } };

function make(opts: { every?: () => number; saving?: () => boolean; list?: ReadonlyArray<{ readonly id: string }>; checkPlastic?: () => Promise<unknown>; cm?: (dir: string, args: readonly string[]) => Promise<string> } = {}) {
  let now = T0;
  const list = opts.list ?? [project];
  const sync = new MainSync({
    manager: {
      list,
      repoProject: (id: string) => list.find((p) => p.id === id),
      ...(opts.checkPlastic ? { checkPlastic: opts.checkPlastic } : {}),
      setPlastic: () => undefined,
      // Update from Plastic goes through the manager, for the tasks in the main folder (B22-81): none here.
      updateMainWithTasks: (root: string) => followBranch(opts.cm ?? (async () => ''), root),
      turnLine: () => ({}),
      setFetchState: () => undefined,
      learnRemoteDefault: () => undefined,
      remoteOf: async () => undefined,
    } as never,
    refresh: async () => undefined,
    publish: () => undefined,
    toast: () => undefined,
    newChat: async () => undefined,
    newWorktree: async () => undefined,
    armSync: () => undefined,
    askClaude: () => undefined,
    open: () => undefined,
    ghHosts: () => [],
    now: () => now,
    ...(opts.every ? { fetchEvery: opts.every } : {}),
    ...(opts.saving ? { saving: opts.saving } : {}),
    ...(opts.cm ? { cm: opts.cm as never } : {}),
  });
  return { sync, at: (minutes: number) => void (now = T0 + minutes * MIN) };
}

beforeEach(() => {
  fetched.length = 0;
});

describe('background fetches (#479)', () => {
  it('turned off: never fetch on their own, and opening a project doesn’t either; Fetch still does', async () => {
    const { sync, at } = make({ every: () => 0 });
    for (const m of [0, 15, 60, 24 * 60]) {
      at(m);
      await sync.backgroundPass();
      expect(await sync.fetchIfStale(project.id)).toBeUndefined();
    }
    expect(fetched).toEqual([]);
    expect(await sync.fetch(project.id)).toEqual({ ok: true });
    expect(fetched).toEqual([project.root]);
  });

  it('a Plastic server that never answers doesn’t hold up a git project’s fetch', async () => {
    const plastic = { id: 'p2', root: '/code/game', base: '/main', plastic: { native: true }, workspaces: [] };
    const { sync } = make({ list: [plastic, project], checkPlastic: () => new Promise(() => undefined) });
    void sync.backgroundPass();
    await waitFor(() => fetched.includes(project.root));
  });
});
