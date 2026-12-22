import { describe, expect, it } from 'vitest';
import { SubAgentTracker } from '../src/agent/runtime/claude/subagents.js';
import { channelOf, type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import { activityOf } from '../src/ui/workspace-models.js';
import { archiveOptionId, confirmMenu } from '../src/ui/menus.js';
import { READS_AFTER_STEP } from '../src/shared/claude-notices.js';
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
const base = (): AppState => reduce(initialState('room'), { type: 'projects', projects: [project] });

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

describe('store: channels, views and sub-agents', () => {
  it('keeps workspace conversations separate and counts unread ones', () => {
    let s = base();
    s = reduce(s, { type: 'chat', id: '1', from: 'me', text: 'hi room', ts: 1, byAgent: false });
    s = reduce(s, { type: 'chat', id: '2', from: 'me', text: 'hi claude', ts: 2, byAgent: false, channel: 'ws:w1' });
    expect(s.log.map((l) => l.channel)).toEqual(['room', 'ws:w1']);
    expect(s.unread).toEqual({ 'ws:w1': 1 });
    s = reduce(s, { type: 'view', view: { kind: 'workspace', id: 'w1', tab: 'chat' } });
    expect(s.unread).toEqual({});
    expect(s.tabs).toEqual(['w1']);
    expect(channelOf(s.view)).toBe('ws:w1');
    s = reduce(s, { type: 'close_tab', id: 'w1' });
    expect(s).toMatchObject({ tabs: [], view: { kind: 'overview' } });
    s = reduce(s, { type: 'history', channel: 'ws:w1', items: [{ id: 'h', type: 'system', channel: 'x', text: 'old', ts: 0, level: 'info' }] });
    expect(s.log.filter((l) => l.channel === 'ws:w1').map((l) => l.id)).toEqual(['h']);
    expect(reduce(s, { type: 'review', review: { workspaceId: 'w1', selected: 0, loading: true } }).review?.loading).toBe(true);
    // tabs for workspaces that disappear are dropped
    const withTab = reduce(s, { type: 'view', view: { kind: 'workspace', id: 'w1', tab: 'chat' } });
    expect(reduce(withTab, { type: 'projects', projects: [] }).tabs).toEqual([]);
  });

  it('tracks sub-agents inside a Claude run', () => {
    let s = base();
    const ev = (event: 'started' | 'sub' | 'done', t = '') => ({ type: 'agent_event' as const, owner: 'me', requestId: 'r', requester: 'me', event, text: t, ts: 1, channel: 'ws:w1' });
    s = reduce(s, ev('started'));
    s = reduce(s, ev('sub', JSON.stringify({ id: 'a', phase: 'start', title: 'Explore' })));
    s = reduce(s, ev('sub', JSON.stringify({ id: 'a', phase: 'step', step: 'Grep x' })));
    s = reduce(s, ev('sub', 'not json'));
    s = reduce(s, ev('sub', JSON.stringify({ phase: 'start' })));
    const item = s.log[0];
    expect(item?.type === 'agent' && item.subagents).toEqual([{ id: 'a', title: 'Explore', steps: ['Grep x'], status: 'running', kind: 'agent', startedAt: 1 }]);
    expect(activityOf(s.log, 'ws:w1')).toMatchObject({ running: true, subagents: 1 });
    s = reduce(s, ev('done', 'all good'));
    const done = s.log[0];
    expect(done?.type === 'agent' && done.subagents[0]?.status).toBe('done');
    expect(activityOf(s.log, 'ws:w1')).toMatchObject({ running: false, last: 'all good' });
  });

  it('keeps the running turn’s start time when a message is steered into it', () => {
    let s = base();
    const at = (requestId: string, event: 'started' | 'text', text: string, ts: number) => reduce(s, { type: 'agent_event', owner: 'me', requestId, requester: 'me', event, text, ts, channel: 'ws:w1' });
    s = at('turn', 'started', '', 1_000);
    s = at('steer', 'text', READS_AFTER_STEP, 12_000);
    expect(activityOf(s.log, 'ws:w1')).toMatchObject({ running: true, startedAt: 1_000 });
    // Its own turn once it is one.
    s = at('steer', 'started', '', 13_000);
    expect(activityOf(s.log, 'ws:w1').startedAt).toBe(12_000);
  });
});

describe('store: per-conversation history', () => {
  it('/clear only clears the conversation you are in and caps history per conversation', () => {
    let s = base();
    s = reduce(s, { type: 'chat', id: '1', from: 'me', text: 'room', ts: 1, byAgent: false });
    s = reduce(s, { type: 'chat', id: '2', from: 'me', text: 'ws', ts: 1, byAgent: false, channel: 'ws:w1' });
    expect(reduce(s, { type: 'clear', channel: 'room' }).log.map((l) => l.channel)).toEqual(['ws:w1']);
    expect(reduce(s, { type: 'clear', channel: 'ws:w1' }).log.map((l) => l.channel)).toEqual(['room']);
    for (let i = 0; i < 1005; i++) s = reduce(s, { type: 'system', text: `n${i}` });
    expect(s.log.filter((l) => l.channel === 'room')).toHaveLength(1000);
    expect(s.log.some((l) => l.channel === 'ws:w1')).toBe(true); // never trimmed by another conversation
  });
});

describe('confirm dialogs', () => {
  it("Delete's Archive Instead picks options only the archive menu has", () => {
    const s = reduce(base(), { type: 'env_changes', id: 'w1', changes: [{ file: '.env', added: ['NEW'], changed: [], removed: ['OLD'], binary: false }] });
    const archive = confirmMenu(s, 'archive', 'w1')!.options.map((o) => o.id);
    const del = confirmMenu(s, 'delete', 'w1')!.options.map((o) => o.id);
    for (const [withEnv, removals] of [[false, false], [true, false], [true, true]] as const) {
      const id = archiveOptionId(withEnv, removals);
      expect(archive).toContain(id);
      // Why the delete dialog has to pick from the archive menu: picking there does nothing.
      expect(del).not.toContain(id);
    }
  });
});
