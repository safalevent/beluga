import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FETCH_EVERY_DEFAULT, fetchEveryMinutes } from '../src/shared/background-fetch.js';
import { Settings } from '../src/shared/settings-schema.js';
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
  it('fetch every 15 minutes by default, as before', async () => {
    const { sync, at } = make();
    await sync.backgroundPass();
    expect(fetched).toHaveLength(1);
    at(10);
    await sync.backgroundPass();
    expect(fetched).toHaveLength(1);
    at(15);
    await sync.backgroundPass();
    expect(fetched).toHaveLength(2);
  });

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

  it('Update main on an up-to-date Plastic project answers without waiting for every task’s check, and runs no cm update (B2-128)', async () => {
    const plastic = { id: 'p2', root: '/code/game', base: '/main', plastic: { native: true }, workspaces: [] };
    const asked: string[][] = [];
    let checked = false;
    const cm = async (_dir: string, args: readonly string[]) => (asked.push([...args]), '/main@game@team (cs:9 - head)\n');
    const { sync } = make({ list: [plastic], cm, checkPlastic: () => ((checked = true), new Promise(() => undefined)) });
    expect(await sync.update(plastic.id, { quiet: true })).toMatchObject({ kind: 'up_to_date', branch: '/main' });
    expect(asked.some((a) => a[0] === 'update')).toBe(false);
    // The tasks' numbers are still asked, after the answer.
    await waitFor(() => checked);
  });
});

describe('the Fetch in the background setting', () => {
  it('reads every 15 minutes when unset or unusable, and keeps 0 and paces in range', () => {
    expect(Settings.parse({}).fetchEvery).toBe(FETCH_EVERY_DEFAULT);
    expect(Settings.parse({ fetchEvery: 0 }).fetchEvery).toBe(0);
    expect(Settings.parse({ fetchEvery: 60 }).fetchEvery).toBe(60);
    for (const bad of [3, -1, 1.5, 100_000, 'often', null]) expect(Settings.parse({ fetchEvery: bad }).fetchEvery).toBe(FETCH_EVERY_DEFAULT);
    expect(fetchEveryMinutes(undefined)).toBe(FETCH_EVERY_DEFAULT);
  });
});
