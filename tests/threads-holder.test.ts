import { describe, expect, it } from 'vitest';
import { familyIds, familyHolds, handmadeIn } from '../src/core/threads/family.js';
import { heldIn, rowHolders } from '../src/core/threads/holder.js';
import { type DomainState, initialState } from '../src/core/store.js';
import { channelsOf, handSourceOf, threadAsksOf, triageFacts } from '../src/core/triage/facts.js';
import { autoArchive } from '../src/core/triage/auto-archive.js';
import { triageKey } from '../src/core/triage/model.js';
import type { ThreadRecord } from '../src/shared/threads.js';
import type { Workspace } from '../src/workspaces/types.js';

const DAY = 86_400_000;
const thread = (parent: string, extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ parent: `ws:${parent}`, parentTitle: parent, root: `ws:${parent}`, depth: 1, task: 't', startedAt: 1, owed: [], ...extra });
const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'chat', projectId: 'chats', external: false, path: `/${id}`, projectRoot: '', createdAt: 1, ...extra }) as Workspace;
const inApp = { projectId: 'app', projectRoot: '/app', kind: 'worktree' as const, branch: 'b' };

function state(workspaces: readonly Workspace[], over: Partial<DomainState> = {}): DomainState {
  const s = initialState('room');
  const by = (id: string) => workspaces.filter((w) => w.projectId === id);
  return {
    ...s,
    selfId: 'me',
    prefs: { ...s.prefs, agentThreads: true, chatCategories: true, archiveSettledDays: 7 },
    projects: [
      { id: 'chats', name: 'Chats', root: '', base: '', workspaces: by('chats') },
      { id: 'app', name: 'app', root: '/app', base: 'main', workspaces: by('app') },
    ],
    ...over,
  };
}
const holders = (s: DomainState) => Object.fromEntries(rowHolders(s));
const run = (channel: string, status = 'started') => ({ id: `r-${channel}`, type: 'agent', owner: 'me', channel, status, text: '', ts: 1 }) as never;
const question = (channel: string) => ({ qid: `q-${channel}`, channel, question: { kind: 'choice' } }) as never;

describe('whose row stands for a thread', () => {
  it('a thread in another project is under the chat that started it, at any depth', () => {
    const s = state([ws('top'), ws('kid', { ...inApp, thread: thread('top') }), ws('grand', { ...inApp, thread: thread('kid', { depth: 2 }) })]);
    expect(holders(s)).toEqual({ kid: 'top', grand: 'top' });
    expect([...heldIn(s, 'top')].sort()).toEqual(['grand', 'kid']);
    expect(heldIn(s, 'kid')).toEqual([]);
  });

  it('a thread keeps its own row when no chat row can stand for it', () => {
    const alone: Workspace[][] = [
      [ws('kid', { ...inApp, thread: thread('gone') })],
      [ws('top', { archived: true }), ws('kid', { ...inApp, thread: thread('top') })],
      [ws('top', { ...inApp, kind: 'main' }), ws('kid', { ...inApp, thread: thread('top') })],
      [ws('top'), ws('kid', { ...inApp, thread: thread('top', { parentGone: true }) })],
      [ws('a', { thread: thread('b') }), ws('b', { thread: thread('a') })],
    ];
    for (const list of alone) expect(holders(state(list))).toEqual({});
    const off = state([ws('top'), ws('kid', { ...inApp, thread: thread('top') })]);
    expect(holders({ ...off, prefs: { ...off.prefs, agentThreads: false } })).toEqual({});
  });

  it('a kept thread stands for the threads under it', () => {
    const s = state([ws('top'), ws('kept', { ...inApp, thread: thread('top', { parentGone: true }) }), ws('under', { ...inApp, thread: thread('kept') })]);
    expect(holders(s)).toEqual({ under: 'kept' });
  });

  it('a worktree made by hand in a chat’s folder is the chat’s, with threads off too, until the chat is archived', () => {
    const hand = ws('hand', { ...inApp, external: true, inChat: 'top' });
    const s = state([ws('top'), hand]);
    expect(holders({ ...s, prefs: { ...s.prefs, agentThreads: false } })).toEqual({ hand: 'top' });
    expect(holders(state([ws('top', { archived: true }), hand]))).toEqual({});
  });

  it('a worktree a plan’s checker made by hand is held by that checker, and the checker’s threads keep their rows (BLG-1377)', () => {
    const plan = { id: 'p1', home: 'ws:home', status: 'running', runs: { m1: { checker: 'chk' } }, activity: [], createdAt: 0 } as never;
    const list = [ws('home'), ws('chk'), ws('hand', { ...inApp, external: true, inChat: 'chk' }), ws('kid', { ...inApp, thread: thread('chk') })];
    const s = state(list);
    const withPlan = { ...s, plans: { ...s.plans, plans: [plan] } };
    expect(holders(withPlan)).toEqual({ hand: 'chk' });
    // No plan: the chat holds both, as before.
    expect(holders(s)).toEqual({ hand: 'chk', kid: 'chk' });
  });
});

describe('what goes with a chat', () => {
  const list = [ws('top'), ws('a', { ...inApp, thread: thread('top') }), ws('a1', { ...inApp, thread: thread('a') }), ws('kept', { ...inApp, thread: thread('top', { parentGone: true }) }), ws('under-kept', { ...inApp, thread: thread('kept') }), ws('hand', { ...inApp, external: true, inChat: 'top' }), ws('talked', { ...inApp, inChat: 'top' })];

  it('its tree deepest first and the worktrees with a conversation in its folder, never a thread kept on its own', () => {
    expect(familyIds(list, 'top')).toEqual(['a1', 'a', 'talked']);
    expect(handmadeIn(list, 'top').map((w) => w.id)).toEqual(['hand']);
  });

  it('ends on a damaged file that holds a cycle', () => {
    expect(familyIds([ws('x', { thread: thread('y') }), ws('y', { thread: thread('x') })], 'x')).toEqual(['y']);
  });

  it('holds the chat while a thread works, waits, asks or failed unseen; an idle or an archived one does not', () => {
    const tree = (extra: Partial<ThreadRecord> = {}, over: Partial<Workspace> = {}) => [ws('top'), ws('kid', { ...inApp, thread: thread('top', extra), ...over })];
    const failed = { outcome: { state: 'failed' as const, summary: 's', at: 2, delivered: true } };
    const ended = { outcome: { state: 'done' as const, summary: 's', at: 2, delivered: true } };
    expect(familyHolds(state(tree(ended)), 'top')).toBe(false);
    expect(familyHolds(state(tree(ended), { log: [run('ws:kid')] }), 'top')).toBe(true);
    expect(familyHolds(state(tree(ended), { questions: [question('ws:kid')] }), 'top')).toBe(true);
    expect(familyHolds(state(tree({ ...ended, owed: ['r'] })), 'top')).toBe(true);
    expect(familyHolds(state(tree({ limit: { at: 9, summary: 's' } })), 'top')).toBe(true);
    const seen = { log: [run('ws:kid', 'error')] };
    expect(familyHolds(state(tree(failed), seen), 'top')).toBe(false);
    expect(familyHolds(state(tree(failed), { ...seen, unread: { 'ws:kid': 1 } }), 'top')).toBe(true);
    expect(familyHolds(state(tree({ ...ended, owed: ['r'] }, { archived: true })), 'top')).toBe(false);
  });
});

describe('a chat’s category speaks for its threads', () => {
  const list = [ws('top'), ws('kid', { ...inApp, thread: thread('top', { outcome: { state: 'done', summary: 's', at: 2, delivered: true } }) })];

  it('a thread has its chat’s record, and its question raises the chat’s hand', () => {
    const s = state(list, { questions: [question('ws:kid')] });
    expect(triageKey(s, 'ws:kid')).toBe('ws:top');
    expect(channelsOf(s, 'ws:top')).toEqual(['ws:top', 'ws:kid']);
    expect(triageFacts(s, 'ws:top').handRaised).toBe(true);
  });

  it('what its threads ask, oldest first: the same asks that raise its hand, less its own', () => {
    const three = [...list, ws('grand', { ...inApp, thread: thread('kid', { depth: 2 }) }), ws('other')];
    const plan = { qid: 'q-plan', channel: 'ws:grand', askedAt: 30, question: { kind: 'plan', plan: 'Do it' } } as never;
    const s = state(three, {
      questions: [{ qid: 'q-own', channel: 'ws:top', askedAt: 1, question: { kind: 'question', questions: [] } } as never, plan, { qid: 'q-kid', channel: 'ws:kid', askedAt: 10, question: { kind: 'question', questions: [] } } as never, question('ws:other')],
      approvals: [{ id: 'a-kid', kind: 'tool', title: 'Bash', detail: 'ls', channel: 'ws:kid', askedAt: 20 }, { id: 'a-none', kind: 'tool', title: 'Bash', detail: '' }],
    });
    expect(threadAsksOf(s, 'top')).toEqual([
      { id: 'q-kid', kind: 'question', channel: 'ws:kid', at: 10 },
      { id: 'a-kid', kind: 'approval', channel: 'ws:kid', at: 20 },
      { id: 'q-plan', kind: 'plan', channel: 'ws:grand', at: 30 },
    ]);
    // The ids are those that raise its hand, less its own.
    expect(threadAsksOf(s, 'top').map((x) => x.id).sort()).toEqual(handSourceOf(s, 'ws:top').openIds.filter((id) => id !== 'q-own').sort());
    // A thread asks nothing for itself here: its chat shows it.
    expect(threadAsksOf(s, 'kid')).toEqual([]);
    expect(threadAsksOf(state(three), 'top')).toEqual([]);
  });

  it('an ask with no time keeps its place after those that have one', () => {
    const s = state(list, { questions: [question('ws:kid')], approvals: [{ id: 'a', kind: 'tool', title: 'Bash', detail: '', channel: 'ws:kid', askedAt: 5 }] });
    expect(threadAsksOf(s, 'top').map((x) => x.id)).toEqual(['a', 'q-ws:kid']);
  });

  it('archives a settled chat by itself only while no thread holds it, and never a thread on its own', () => {
    const settled = { settled: { at: 0, why: 'idle' as const } };
    const triage = { 'ws:top': settled, 'ws:kid': settled };
    expect(autoArchive(state(list, { triage }), 8 * DAY)).toEqual(['top']);
    expect(autoArchive(state(list, { triage, log: [run('ws:kid')] }), 8 * DAY)).toEqual([]);
    expect(autoArchive(state(list, { triage, questions: [question('ws:kid')] }), 8 * DAY)).toEqual([]);
  });
});
