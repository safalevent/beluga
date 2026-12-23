import { describe, expect, it } from 'vitest';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { type ThreadFamilySource, startedHere, startedWords, threadFamilyView, startedBy, threadSender, threadStateOf } from '../packages/mac/src/threads/threads-model.js';

const thread = (parent: string, startedAt = 1, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent, parentTitle: 'parent', root: parent, depth: 1, task: 't', startedAt, owed: [], ...extra });
const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'chat', projectId: 'p', external: false, path: `/${id}`, projectRoot: '/p', createdAt: 1, ...extra }) as Workspace;
const source = (workspaces: Workspace[], on = true, homes: string[] = []): ThreadFamilySource =>
  ({ assistant: { chats: [], active: 'one' }, prefs: { agentThreads: on }, projects: [{ id: 'p', name: 'p', root: '/p', workspaces }], log: [], approvals: [], questions: [], plans: { plans: homes.map((home, i) => ({ id: `plan${i}`, home })) }, board: { issues: [] } }) as unknown as ThreadFamilySource;
const done = (state: 'done' | 'failed' = 'done') => ({ state, summary: 's', at: 2, delivered: true });

describe('a parent that went', () => {
  it('a thread marked parentGone has no link, also when a chat with that id is there', () => {
    const list = [ws('top'), ws('kid', { thread: thread('ws:top', 1, { parentGone: true }) })];
    expect(startedBy(source(list), 'ws:kid')).toEqual({ title: 'parent', gone: true });
  });
});

describe('a thread’s mark and state', () => {
  it('reads a thread’s state from the log and its record', () => {
    const empty = { log: [], approvals: [], questions: [] } as never;
    expect(threadStateOf(empty, ws('x'))).toBeUndefined();
    expect(threadStateOf(empty, ws('x', { thread: thread('ws:top', 1, { owed: ['r'] }) }))).toBe('queued');
    expect(threadStateOf(empty, ws('x', { thread: thread('ws:top', 1, { outcome: done('failed') }) }))).toBe('failed');
    const running = { log: [{ type: 'agent', channel: 'ws:x', status: 'started', steps: [], subagents: [], text: '' }], approvals: [], questions: [] } as never;
    expect(threadStateOf(running, ws('x', { thread: thread('ws:top', 1, { owed: ['r'] }) }))).toBe('running');
    const asking = { log: [{ type: 'agent', channel: 'ws:x', status: 'started', steps: [], subagents: [], text: '' }], approvals: [], questions: [{ channel: 'ws:x' }] } as never;
    expect(threadStateOf(asking, ws('x', { thread: thread('ws:top', 1) }))).toBe('needs_you');
  });

  it('BLG-1619: an owed turn whose card ended is not Queued, and the parent stops waiting on it', () => {
    const kid = ws('kid', { thread: thread('ws:top', 1, { owed: ['r'], outcome: done() }) });
    const ended = { ...source([ws('top'), kid]), log: [{ type: 'agent', requestId: 'r', channel: 'ws:kid', status: 'done', ts: 1, endTs: 2, steps: [], subagents: [], text: 'ok' }] } as never;
    expect(threadStateOf(ended, kid)).toBe('done');
    expect(startedWords(startedHere(ended, 'ws:top'))).toEqual({ lead: '1 thread', needs: 0, working: false });
  });
});

describe('a chat waiting on its threads', () => {
  const at = (workspaces: Workspace[], extra: object = {}): ThreadFamilySource => ({ ...source(workspaces), self: {}, ...extra }) as ThreadFamilySource;
  const running = (id: string) => ({ type: 'agent', channel: `ws:${id}`, status: 'started', steps: [], subagents: [], text: '', ts: 1 });
  const top = ws('top');
  const kids = [ws('work', { thread: thread('ws:top', 2) }), ws('ask', { thread: thread('ws:top', 3) }), ws('over', { thread: thread('ws:top', 1, { outcome: done() }) }), ws('queued', { thread: thread('ws:top', 4, { owed: ['r'] }) })];

  const asking = { questions: [{ channel: 'ws:ask' }] };
  const all = [['ask', 'needs_you'], ['work', 'running'], ['queued', 'queued'], ['over', 'done']];

  it('lists every thread, the one that needs you first and the finished last, and waits on the open ones', () => {
    const here = startedHere(at([top, ...kids], { log: [running('work'), running('ask')], ...asking }), 'ws:top');
    expect(here.rows.map((r) => [r.id, r.state])).toEqual(all);
    expect(startedWords(here)).toEqual({ lead: 'Waiting on 3 threads', needs: 1, working: true });
  });

  it('keeps them while the chat’s own agent works', () => {
    const here = startedHere(at([top, ...kids], { log: [running('top'), running('work'), running('ask')], ...asking }), 'ws:top');
    expect(here.rows.map((r) => [r.id, r.state])).toEqual(all);
    expect(startedWords(here).lead).toBe('3 threads working');
  });

  it('keeps settled ones, newest first, and drops archived ones', () => {
    const over = (id: string, endedAt: number, extra: Partial<Workspace> = {}) => ws(id, { thread: thread('ws:top', 1, { outcome: { ...done(), at: endedAt } }), ...extra });
    const here = startedHere(at([top, over('old', 5), over('new', 9), over('put-away', 10, { archived: true } as Partial<Workspace>)]), 'ws:top');
    expect(here.rows.map((r) => r.id)).toEqual(['new', 'old']);
    expect(startedWords(here)).toEqual({ lead: '2 threads', needs: 0, working: false });
  });

  it('a worktree that only posts a note back (start_worktree, askedFrom) is not waited on: the chat did not listen', () => {
    const started = [ws('r1', { kind: 'worktree', askedFrom: { chat: 'mac:assistant' } }), ws('t1', { kind: 'worktree', startedInChat: 'mac:assistant' })];
    const st = at([top, ...started], { log: [running('r1'), running('t1')] });
    expect(startedHere(st, 'mac:assistant').rows.map((r) => r.id)).toEqual(['t1']);
    expect(startedHere(at([top, started[0]!], { log: [running('r1')] }), 'mac:assistant').rows).toEqual([]);
  });
});

describe('the Threads panel', () => {
  const panel = (workspaces: Workspace[], extra: object = {}): ThreadFamilySource => ({ ...source(workspaces), self: { defaultAgent: { runtime: 'claude', label: 'Claude' } }, ...extra }) as ThreadFamilySource;
  const running = (id: string) => ({ type: 'agent', channel: `ws:${id}`, status: 'started', steps: [], subagents: [], text: '', ts: 1 });

  it('Stop all reaches every working descendant, deepest first, and no archived or settled one', () => {
    const top = ws('top');
    const list = [top, ws('kid', { thread: thread('ws:top', 1) }), ws('grand', { thread: thread('ws:kid', 2) }), ws('over', { thread: thread('ws:top', 3, { outcome: done() }) }), ws('kept', { thread: thread('ws:top', 4), archived: true } as Partial<Workspace>)];
    const view = threadFamilyView(panel(list, { log: [running('kid'), running('grand'), running('kept')] }), top, [])!;
    expect(view.stoppable).toEqual(['grand', 'kid']);
    expect(view.rows.map((r) => r.id)).toEqual(['kid', 'over']);
    expect(view.running).toBe(1);
  });

  it('threads.stop stops one child through the host, and refuses a chat that is no thread', () => {
    const stopped: string[] = [];
    const session = { host: { stopRun: (c: string) => stopped.push(c) }, workspaces: { manager: { find: (id: string) => (id === 'kid' ? ws('kid', { thread: thread('ws:top') }) : ws(id)) } } };
    HANDLERS['threads.stop'](session as never, 'kid');
    expect(stopped).toEqual(['ws:kid']);
    expect(() => HANDLERS['threads.stop'](session as never, 'top')).toThrow('not a child thread');
  });
});

describe('a child chat', () => {
  const state = (workspaces: Workspace[], on = true): ThreadFamilySource => ({ ...source(workspaces, on), self: { defaultAgent: { runtime: 'claude', label: 'Claude' } } }) as ThreadFamilySource;
  const top = ws('top', { name: 'Top chat' } as Partial<Workspace>);
  const kid = ws('kid', { thread: { ...thread('ws:top', 7), parentTitle: 'Old title' }, agent: { runtime: 'codex', label: 'Codex' } as Workspace['agent'] });

  it('labels only the messages the thread tools sent', () => {
    const s = state([top, kid]);
    expect(threadSender(s, { channel: 'ws:kid', byAgent: true, request: 'r1' })).toBe('Top chat');
    expect(threadSender(s, { channel: 'ws:kid', byAgent: true })).toBeUndefined();
    expect(threadSender(s, { channel: 'ws:kid', byAgent: false, request: 'r1' })).toBeUndefined();
    expect(threadSender(s, { channel: 'ws:top', byAgent: true, request: 'r1' })).toBeUndefined();
  });
});
