import { describe, expect, it } from 'vitest';
import { API } from '../src/ipc/api.js';
import { worktreeMode } from '../src/ui/submit.js';

describe('the first worktree message', () => {
  it.each([
    [{ terminal: false, plan: false, tasks: true }, { tasks: true }],
    // Planned in the chat: never its terminal, and no plan mode on top (a plan's own conversation has none).
    [{ terminal: true, plan: true, tasks: true }, { tasks: true }],
    [{ terminal: true, plan: true, tasks: false }, { terminal: true, plan: true }],
    [{ terminal: false, plan: false, tasks: false }, {}],
  ])('the picked mode %o starts the worktree with %o', (picked, options) => {
    expect(worktreeMode(picked)).toEqual(options);
    expect(API['workspaces.startWorktree'].args.parse(['proj', 'Build refunds', options])[2]).toEqual(options);
  });
});
