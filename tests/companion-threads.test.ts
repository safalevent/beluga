import { describe, expect, it, vi } from 'vitest';
import { calls } from '../packages/companion/lib/link/calls.js';
import { nestRows } from '../packages/companion/lib/thread-rows.js';
import { branchStep } from '../src/companion/branch-steps.js';
import { phoneMay } from '../src/companion/coverage.js';
import { ConvView, type ConvSummary, type Topic } from '../src/companion/protocol.js';
import { type ViewContext, viewOf } from '../src/companion/views.js';
import { type DomainState, initialState } from '../src/core/store.js';
import { parseArgs } from '../src/ipc/api.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';

const ME = 'me0000000000000000000000000000me';
const ctx: ViewContext = { refs: { output: () => undefined }, mac: { name: 'Mac', version: '2' } };

const thread = (parent: string, startedAt = 1, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent, parentTitle: 'Old title', root: parent, depth: 1, task: 'SECRET TASK `rm -rf`', startedAt, owed: [], ...extra });
const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: `${id} chat`, kind: 'chat', projectId: 'p', external: false, path: `/${id}`, projectRoot: '/p', createdAt: 1, ...extra }) as Workspace;

function state(workspaces: Workspace[], on = true, extra: Partial<DomainState> = {}): DomainState {
  return { ...initialState('room', 'ask', { agentThreads: on }), selfId: ME, projects: [{ id: 'p', name: 'p', root: '/p', workspaces }], ...extra } as DomainState;
}
const conv = (st: DomainState, id: string) => ConvView.parse(viewOf(st, ctx, `conv:ws:${id}` as Topic));

const codex = { runtime: 'codex', label: 'Codex' } as Workspace['agent'];
const family = () => [ws('top', { agent: codex }), ws('kid', { thread: thread('ws:top', 2) }), ws('grand', { thread: thread('ws:kid', 3) })];

describe('the protocol', () => {
  it('a family from an older Mac, with no sub-agents, still reads', () => {
    expect(ConvView.shape.threadFamily.unwrap().safeParse({ children: [], chat: 'top', stoppable: [] }).success).toBe(true);
  });
});

describe('a chat’s Threads', () => {
  it('carries no code: a thread’s task and result stay off the phone', () => {
    const st = state([ws('top'), ws('kid', { thread: thread('ws:top', 1, { outcome: { state: 'done', summary: 'Ran `rm -rf`', at: 2, delivered: true } }) })]);
    expect(JSON.stringify(conv(st, 'top').threadFamily)).not.toMatch(/rm -rf|SECRET/);
  });
});

describe('Stop from the phone', () => {
  const session = () => {
    const stopped: string[] = [];
    return { stopped, s: { host: { stopRun: (c: string, _o?: unknown) => stopped.push(c) }, workspaces: { manager: { find: (id: string) => (id === 'kid' ? ws('kid', { thread: thread('ws:top') }) : ws(id)) } } } };
  };

  it('threads.stop is a phone call, and stops that child on the Mac', () => {
    expect(phoneMay('threads.stop')).toBe(true);
    const call = calls.stopThread('kid');
    const { s, stopped } = session();
    HANDLERS['threads.stop'](s as never, ...parseArgs('threads.stop', call.args));
    expect(stopped).toEqual(['ws:kid']);
  });
});

describe('archive and delete from the phone', () => {
  const topic = 'conv:ws:top';
  const session = (workspaces: Workspace[]) => {
    const archive = vi.fn(async () => true);
    const remove = vi.fn(async () => true);
    return { archive, remove, s: { store: { getState: () => state(workspaces) }, workspaces: { archive, remove, manager: { find: () => ws('top', { kind: 'worktree', branch: 'b' }) } } } };
  };

  it('a delete that Beluga refused is not called a delete', async () => {
    const { s, remove } = session(family());
    remove.mockResolvedValueOnce(false);
    const res = await branchStep(s as never, topic, 'delete', 'with');
    expect(res).toMatchObject({ ok: false, message: expect.stringContaining('was not deleted') });
  });

  it('an older phone that asks to keep them, or says nothing of them before a delete, changes nothing', async () => {
    const { s, archive, remove } = session(family());
    expect(parseArgs('companion.branchStep', [topic, 'archive', 'keep'])).toEqual([topic, 'archive', 'keep']);
    await expect(branchStep(s as never, topic, 'archive', 'keep')).rejects.toThrow('Beluga did nothing');
    await expect(branchStep(s as never, topic, 'delete', 'keep')).rejects.toThrow('Beluga did nothing');
    await expect(branchStep(s as never, topic, 'delete')).rejects.toThrow('Beluga did nothing');
    expect(archive).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    const alone = session([ws('top')]);
    await branchStep(alone.s as never, topic, 'delete');
    expect(alone.remove).toHaveBeenCalledWith('top');
  });
});

describe('the rows of Work', () => {
  const c = (id: string, parent?: string): ConvSummary => ({ topic: `conv:ws:${id}`, title: id, status: 'idle', ...(parent ? { parent: `conv:ws:${parent}` } : {}) }) as ConvSummary;
  const flat = (rows: ReturnType<typeof nestRows>) => rows.map((r) => [r.conv.title, r.depth]);

  it('never loses a row to a loop', () => {
    expect(flat(nestRows([c('a', 'b'), c('b', 'a')])).map(([t]) => t).sort()).toEqual(['a', 'b']);
  });
});
