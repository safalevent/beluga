import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from '../src/shared/settings-schema.js';
import { PrefsPatch } from '../src/ipc/api.js';

/**
 * Update main on its own (Settings › Workspaces): after a fetch finds new commits, main
 * fast-forwards by itself, but only a clean fast-forward. Anything that needs a decision is left
 * to the Update main button. Off until you turn it on.
 */

const updates: string[] = [];
vi.mock('../src/workspaces/sync.js', async (original) => ({
  ...(await original<typeof import('../src/workspaces/sync.js')>()),
  fetchRemote: vi.fn(async () => ({ ok: true })),
  updateDefault: vi.fn(async (root: string, _base: string, opts: { fetch?: boolean } = {}) => {
    updates.push(`${root}${opts.fetch === false ? '' : ' +fetch'}`);
    return { kind: 'updated', branch: 'main', upstream: 'origin/main', commits: 3 };
  }),
}));

const { MainSync } = await import('../src/core/main-sync.js');

type Line = { local?: boolean; ahead?: number; behind?: number; operation?: 'merge' };

function make(opts: { on?: boolean; line?: Line; holder?: string } = {}) {
  const project = { id: 'p1', root: '/code/app', base: 'origin/main', sync: { branch: 'main', upstream: 'origin/main', remote: 'origin', local: true, ahead: 0, behind: 2, onDefault: true, dirty: 0, ...opts.line } };
  const toasts: string[] = [];
  const sync = new MainSync({
    manager: {
      list: [project],
      repoProject: () => project,
      setFetchState: () => undefined,
      learnRemoteDefault: () => undefined,
      remoteOf: async () => undefined,
      turnLine: () => ({ holder: opts.holder }),
      find: () => undefined,
    } as never,
    refresh: async () => undefined,
    publish: () => undefined,
    toast: (text) => void toasts.push(text),
    newChat: async () => undefined,
    newWorktree: async () => undefined,
    armSync: () => undefined,
    askClaude: () => undefined,
    open: () => undefined,
    ghHosts: () => [],
    autoUpdate: () => opts.on ?? true,
  });
  return { sync, project, toasts };
}

beforeEach(() => {
  updates.length = 0;
});

describe('Update main on its own', () => {
  it('on: a fetch that finds new commits fast-forwards main, without fetching again, and says so', async () => {
    const { sync, toasts } = make();
    await sync.backgroundPass();
    expect(updates).toEqual(['/code/app']);
    expect(toasts).toEqual(['main updated on its own (3 new commits)']);
  });

  it('off: a fetch only fetches', async () => {
    const { sync, project, toasts } = make({ on: false });
    expect(await sync.fetch(project.id)).toEqual({ ok: true });
    expect(updates).toEqual([]);
    expect(toasts).toEqual([]);
  });

  it('leaves main alone when it is current, has commits of its own, is stopped halfway, or is only on the remote', async () => {
    for (const line of [{ behind: 0 }, { ahead: 1 }, { operation: 'merge' as const }, { local: false }]) {
      const { sync, project, toasts } = make({ line });
      await sync.fetch(project.id);
      expect(toasts).toEqual([]);
    }
    expect(updates).toEqual([]);
  });

  it('leaves main alone while a task holds the main folder', async () => {
    const { sync, project } = make({ holder: 'ws1' });
    await sync.fetch(project.id);
    expect(updates).toEqual([]);
  });

  it('is off unless you turn it on, and a settings change can turn it on', () => {
    expect(Settings.parse({}).autoUpdateMain).toBe(false);
    expect(Settings.parse({ autoUpdateMain: true }).autoUpdateMain).toBe(true);
    expect(Settings.parse({ autoUpdateMain: 'yes' }).autoUpdateMain).toBe(false);
    expect(PrefsPatch.safeParse({ autoUpdateMain: true }).success).toBe(true);
  });
});
