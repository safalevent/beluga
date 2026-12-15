import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDemoWorkspaces } from '../src/demo.js';
import { demoMachines } from '../src/machines/demo.js';
import { runningWork } from '../src/machines/info.js';

/** The demo's computers (BLG-779): a Mac mini at home (Always On) and build-box (an AWS server) running a demo worktree. */

describe('the demo’s computers', () => {
  it('the build-box runs one of the demo’s own worktrees, so it opens and streams as a local one', async () => {
    const mgr = await createDemoWorkspaces();
    const [, aws] = demoMachines({ projects: mgr.list });
    const work = aws!.info!.work!;
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({ project: 'bob-api', worktree: 'webhook-retries' });
    const ws = mgr.list.flatMap((p) => p.workspaces).find((w) => `ws:${w.id}` === work[0]!.channel);
    expect(ws && existsSync(ws.path)).toBe(true);
    expect(aws!.info!.agentsRunning).toBe(1);
  }, 60_000);

  it('a real computer says which worktrees have a run going', () => {
    const projects = [{ id: 'p', name: 'api', root: '/r', base: 'main', workspaces: [{ id: 'w1', name: 'one' }, { id: 'w2', name: 'two' }] }] as never;
    const log = [{ type: 'agent', channel: 'ws:w2', status: 'tool' }, { type: 'agent', channel: 'ws:w1', status: 'done' }] as never;
    expect(runningWork({ projects, log })).toEqual([{ project: 'api', worktree: 'two', channel: 'ws:w2' }]);
  });
});
