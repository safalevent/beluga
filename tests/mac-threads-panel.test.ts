import { describe, expect, it } from 'vitest';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { type ThreadFamilySource, startedHere, startedWords, threadFamilyView, threadStateOf } from '../packages/mac/src/threads/threads-model.js';

const thread = (parent: string, startedAt = 1, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent, parentTitle: 'parent', root: parent, depth: 1, task: 't', startedAt, owed: [], ...extra });
const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'chat', projectId: 'p', external: false, path: `/${id}`, projectRoot: '/p', createdAt: 1, ...extra }) as Workspace;
const source = (workspaces: Workspace[], on = true, homes: string[] = []): ThreadFamilySource =>
  ({ assistant: { chats: [], active: 'one' }, prefs: { agentThreads: on }, projects: [{ id: 'p', name: 'p', root: '/p', workspaces }], log: [], approvals: [], questions: [], plans: { plans: homes.map((home, i) => ({ id: `plan${i}`, home })) }, board: { issues: [] } }) as unknown as ThreadFamilySource;
const done = (state: 'done' | 'failed' = 'done') => ({ state, summary: 's', at: 2, delivered: true });

describe('a thread’s mark and state', () => {
  it('BLG-1619: an owed turn whose card ended is not Queued, and the parent stops waiting on it', () => {
    const kid = ws('kid', { thread: thread('ws:top', 1, { owed: ['r'], outcome: done() }) });
    const ended = { ...source([ws('top'), kid]), log: [{ type: 'agent', requestId: 'r', channel: 'ws:kid', status: 'done', ts: 1, endTs: 2, steps: [], subagents: [], text: 'ok' }] } as never;
    expect(threadStateOf(ended, kid)).toBe('done');
    expect(startedWords(startedHere(ended, 'ws:top'))).toEqual({ lead: '1 thread', needs: 0, working: false });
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
