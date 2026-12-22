import { describe, expect, it } from 'vitest';
import { runningWork } from '../src/machines/info.js';

/** The demo's computers (BLG-779): a Mac mini at home (Always On) and build-box (an AWS server) running a demo worktree. */

describe('the demo’s computers', () => {
  it('a real computer says which worktrees have a run going', () => {
    const projects = [{ id: 'p', name: 'api', root: '/r', base: 'main', workspaces: [{ id: 'w1', name: 'one' }, { id: 'w2', name: 'two' }] }] as never;
    const log = [{ type: 'agent', channel: 'ws:w2', status: 'tool' }, { type: 'agent', channel: 'ws:w1', status: 'done' }] as never;
    expect(runningWork({ projects, log })).toEqual([{ project: 'api', worktree: 'two', channel: 'ws:w2' }]);
  });
});
