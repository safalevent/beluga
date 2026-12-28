import { describe, expect, it } from 'vitest';
import { SubAgentTracker } from '../src/agent/runtime/claude/subagents.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (over: Partial<Workspace>): Workspace => ({
  id: 'w1', projectRoot: '/p', name: 'fix-auth', path: '/wt/fix-auth', kind: 'worktree', branch: 'klaud/fix-auth', base: 'origin/main',
  createdAt: 1, projectId: 'p1', external: false, status: { changed: 2, ahead: 3, behind: 0 }, ...over,
});
const project: Project = {
  id: 'p1', name: 'app', root: '/p', base: 'origin/main',
  workspaces: [
    ws({ id: 'main', name: 'main', kind: 'main', branch: 'main', status: { changed: 0, ahead: 0, behind: 0 } }),
    ws({}),
    ws({ id: 'c1', name: 'question', kind: 'chat', status: undefined }),
    ws({ id: 'old', name: 'old', archived: true }),
  ],
};

describe('sub-agent tracking', () => {
  it('follows Task tool calls through the stream', () => {
    const t = new SubAgentTracker('/repo');
    const launch = { type: 'tool_use', id: 't1', name: 'Task', input: { subagent_type: 'Explore', description: 'find auth' } };
    expect(t.isLaunch(launch)).toBe(true);
    expect(t.assistant(null, [launch, { type: 'text' }])).toEqual([{ id: 't1', phase: 'start', title: 'Explore · find auth' }]);
    expect(t.assistant('t1', [{ type: 'tool_use', name: 'Read', input: { file_path: '/repo/src/a.ts' } }])).toEqual([{ id: 't1', phase: 'step', step: 'Read src/a.ts' }]);
    expect(t.assistant('other', [{ type: 'tool_use', name: 'Read', input: {} }])).toEqual([]);
    expect(t.user([{ type: 'tool_result', tool_use_id: 't1' }])).toEqual([{ id: 't1', phase: 'done' }]);
    expect(t.user([{ type: 'tool_result', tool_use_id: 't1' }])).toEqual([]);
    expect(t.user('plain text')).toEqual([]);
    expect(t.assistant(null, [{ type: 'tool_use', id: 't2', name: 'Agent', input: {} }])[0]?.title).toBe('sub-agent');
  });

  it('follows background tasks (terminals and agents)', () => {
    const t = new SubAgentTracker();
    expect(t.task({ subtype: 'task_started', task_id: 'b1', description: 'npm run dev' })).toEqual([{ id: 'b1', phase: 'start', title: 'npm run dev', kind: 'background' }]);
    expect(t.task({ subtype: 'task_progress', task_id: 'b1', description: 'listening on 3000' })).toEqual([{ id: 'b1', phase: 'step', step: 'listening on 3000' }]);
    expect(t.task({ subtype: 'task_updated', task_id: 'b1', patch: { status: 'running' } })).toEqual([]);
    expect(t.task({ subtype: 'task_notification', task_id: 'b1', status: 'failed', summary: 'exit 1' })).toEqual([{ id: 'b1', phase: 'done', failed: true, step: 'exit 1' }]);
    expect(t.task({ subtype: 'task_progress', task_id: 'b1', description: 'late' })).toEqual([]); // finished
    expect(t.task({ subtype: 'task_started' })).toEqual([]);
    t.assistant(null, [{ type: 'tool_use', id: 'sub1', name: 'Task', input: {} }]);
    expect(t.task({ subtype: 'task_started', task_id: 'x', tool_use_id: 'sub1' })).toEqual([]); // already shown as a sub-agent
    t.task({ subtype: 'task_started', task_id: 'b2', description: 'watch' });
    expect(t.task({ subtype: 'task_updated', task_id: 'b2', patch: { status: 'completed' } })).toEqual([{ id: 'b2', phase: 'done', failed: false }]);
  });

  it('shows a command Claude waits on as its step, and as work on the side only once it moves to the background', () => {
    const t = new SubAgentTracker();
    expect(t.task({ subtype: 'task_started', task_id: 'f1', tool_use_id: 'bash1', description: 'Download the packages', is_backgrounded: false })).toEqual([]);
    expect(t.task({ subtype: 'task_progress', task_id: 'f1', description: 'half way' })).toEqual([]);
    // Its row is the call's: it takes the place of the command's step.
    expect(t.task({ subtype: 'task_updated', task_id: 'f1', patch: { is_backgrounded: true } })).toEqual([{ id: 'bash1', phase: 'start', title: 'Download the packages', kind: 'background' }]);
    expect(t.task({ subtype: 'task_progress', task_id: 'f1', description: 'done soon' })).toEqual([{ id: 'bash1', phase: 'step', step: 'done soon' }]);
    expect(t.task({ subtype: 'task_notification', task_id: 'f1', status: 'completed' })).toEqual([{ id: 'bash1', phase: 'done', failed: false }]);
    // Finished in the foreground: never a row of its own.
    t.task({ subtype: 'task_started', task_id: 'f2', description: 'npm test', is_backgrounded: false });
    expect(t.task({ subtype: 'task_updated', task_id: 'f2', patch: { status: 'completed' } })).toEqual([]);
    expect(t.task({ subtype: 'task_started', task_id: 'h', description: 'housekeeping', skip_transcript: true })).toEqual([]);
  });

  it('keeps a sub-agent launched in the background running until its task finishes', () => {
    const t = new SubAgentTracker();
    t.assistant(null, [{ type: 'tool_use', id: 'bg', name: 'Agent', input: { description: 'run tests', run_in_background: true } }]);
    expect(t.user([{ type: 'tool_result', tool_use_id: 'bg' }])).toEqual([]); // "launched", still working
    expect(t.task({ subtype: 'task_started', task_id: 'k', tool_use_id: 'bg', description: 'run tests' })).toEqual([]);
    expect(t.task({ subtype: 'task_progress', task_id: 'k', description: 'Ran npm test' })).toEqual([]);
    expect(t.task({ subtype: 'task_notification', task_id: 'k', status: 'completed' })).toEqual([{ id: 'bg', phase: 'done', failed: false }]);
  });
});
