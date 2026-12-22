import { describe, expect, it } from 'vitest';
import { followBranch } from '../src/workspaces/plastic-tasks.js';
import { MainSync } from '../src/core/main-sync.js';

/** B22-105: a task merged in Plastic outside Beluga that the main folder couldn't follow is a Needs You, never swallowed. */
describe('the main folder following a task merged in Plastic', () => {
  const project = { id: 'p1', name: 'game', root: '/code/game', base: '/main', workspaces: [], plastic: { native: true } };

  function make(turnLine: () => { holder?: string }, cm: () => Promise<string>) {
    const stuck: Array<{ id: string; why?: string }> = [];
    const sync = new MainSync({
      manager: { list: [project], repoProject: () => project, turnLine, find: () => ({ id: 't1', name: 'fix-jump', base: '/main' }), followMain: (root: string, into: string) => followBranch(cm, root, into) } as never,
      refresh: async () => undefined,
      publish: () => undefined,
      toast: () => undefined,
      newChat: async () => undefined,
      newWorktree: async () => undefined,
      armSync: () => undefined,
      askClaude: () => undefined,
      open: () => undefined,
      ghHosts: () => [],
      cm: cm as never,
      stuck: (id: string, s?: { why: string }) => void stuck.push({ id, why: s?.why }),
    } as never);
    const follow = (sync as unknown as { followLanded: (p: unknown, ids: string[]) => Promise<void> }).followLanded.bind(sync);
    return { follow, stuck };
  }

  it('cm failing: the Needs You says why', async () => {
    const { follow, stuck } = make(() => ({}), async () => {
      throw new Error('The server is unreachable');
    });
    await follow(project, ['t1']);
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.why).toContain('unreachable');
  });

  it('a step that throws before cm runs: a Needs You too, and nothing thrown', async () => {
    let calls = 0;
    // Free when it looks, taken a moment later (the update itself refuses).
    const { follow, stuck } = make(() => (calls++ ? { holder: 't9' } : {}), async () => '');
    await expect(follow(project, ['t1'])).resolves.toBeUndefined();
    expect(stuck).toHaveLength(1);
    expect(stuck[0]!.why).toContain('fix-jump');
  });
});
