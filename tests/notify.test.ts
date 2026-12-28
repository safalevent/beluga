import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store, initialState, reduce, type Action, type DomainState } from '../src/core/store.js';
import { AttentionRegistry } from '../src/core/attention.js';
import { ClientStore } from '../src/client/client-store.js';
import { Notifier, detectNotices } from '../src/core/notify.js';
import type { Issue } from '../src/core/board/model.js';
import type { PeerInfo } from '../src/protocol.js';
import type { Project } from '../src/workspaces/types.js';

const me: PeerInfo = { peerId: 'me', name: 'kay', agent: true, shares: [] };
const bob: PeerInfo = { peerId: 'b', name: 'bob', agent: true, shares: [] };
const cat: PeerInfo = { peerId: 'c', name: 'cat', agent: false, shares: [] };

const project: Project = {
  id: 'p1',
  name: 'app',
  root: '/tmp/app',
  base: 'main',
  workspaces: [{ id: 'w1', projectId: 'p1', projectRoot: '/tmp/app', name: 'add-auth', path: '/tmp/app-w1', kind: 'worktree', createdAt: 0, external: false }],
};

const apply = (s: DomainState, ...actions: Action[]): DomainState => actions.reduce(reduce, s);
const base = (): DomainState =>
  apply(initialState('room'), { type: 'peers', peers: [me, bob] }, { type: 'welcome', self: me }, { type: 'projects', projects: [project] });

const ev = (owner: string, requester: string, event: 'started' | 'text' | 'done' | 'error' | 'denied', text = '', channel = 'ws:w1'): Action => ({
  type: 'agent_event',
  owner,
  requestId: 'r1',
  requester,
  event,
  text,
  ts: 1,
  channel,
});

describe('detectNotices: runs', () => {
  it("announces a friend's Claude working for you, but not for someone else", () => {
    const withCat = apply(base(), { type: 'peers', peers: [me, bob, cat] });
    const forMe = apply(withCat, ev('b', 'me', 'started', '', 'room'));
    expect(detectNotices(forMe, apply(forMe, ev('b', 'me', 'done', 'ok', 'room')))).toEqual([
      { kind: 'done', title: "bob's Claude finished in the group chat", body: 'ok', channel: 'room' },
    ]);
    const catRun = apply(withCat, ev('b', 'c', 'started', '', 'room'));
    expect(detectNotices(catRun, apply(catRun, ev('b', 'c', 'done', 'ok', 'room')))).toEqual([]);
  });
});

describe('detectNotices: needs you', () => {
  it('announces new approvals only', () => {
    const s0 = base();
    const s1 = apply(s0, { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Run npm test?', detail: '`npm test`\nin /app' } });
    expect(detectNotices(s0, s1)).toEqual([{ kind: 'needsYou', tag: 'approval', ref: 'a1', title: 'Run npm test?', body: 'npm test' }]);
    const s2 = apply(s1, { type: 'approval_add', approval: { id: 'a2', kind: 'request', title: 'bob asks', detail: '' } });
    expect(detectNotices(s1, s2)).toEqual([{ kind: 'needsYou', tag: 'approval', ref: 'a2', title: 'bob asks', body: '' }]);
    expect(detectNotices(s2, apply(s2, { type: 'approval_remove', id: 'a1' }))).toEqual([]);
  });
});

describe('Notifier', () => {
  let store: Store;
  let screen: ClientStore;
  let desktop: ReturnType<typeof vi.fn<(n: { title: string; body: string; sound: boolean }) => void>>;
  let notifier: Notifier;

  /** A store with one screen attached, showing the room (the way the terminal UI starts). */
  const start = (state: DomainState = base(), burstMs?: number): void => {
    store = new Store(state);
    const attention = new AttentionRegistry(store);
    desktop = vi.fn<(n: { title: string; body: string; sound: boolean }) => void>();
    notifier = new Notifier({ store, desktop, burstMs });
    screen = new ClientStore(store, (a) => attention.set('screen', a));
  };
  const finishRun = (requestId: string, channel: string, text = 'ok'): void => {
    store.dispatch({ ...(ev('me', 'me', 'started', '', channel) as Extract<Action, { type: 'agent_event' }>), requestId });
    store.dispatch({ ...(ev('me', 'me', 'done', text, channel) as Extract<Action, { type: 'agent_event' }>), requestId });
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    notifier?.stop();
    vi.useRealTimers();
  });

  it('adds to the inbox and raises one desktop notification', () => {
    start();
    finishRun('r1', 'ws:w1', 'shipped');
    expect(store.getState().inbox).toMatchObject([{ kind: 'done', title: 'Claude finished in add-auth', body: 'shipped', channel: 'ws:w1', read: false }]);
    expect(desktop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(desktop).toHaveBeenCalledTimes(1);
    expect(desktop).toHaveBeenCalledWith({ title: 'Claude finished in add-auth', body: 'shipped', sound: true, tone: { kind: 'mac', id: 'Glass' }, volume: 0.7, channel: 'ws:w1' });
  });

  it('stays quiet about the conversation you are looking at, unless away', () => {
    start();
    screen.dispatch({ type: 'view', view: { kind: 'workspace', id: 'w1', tab: 'chat' } });
    finishRun('r1', 'ws:w1');
    vi.runAllTimers();
    expect(store.getState().inbox).toEqual([]);
    expect(desktop).not.toHaveBeenCalled();

    screen.dispatch({ type: 'away', away: true });
    finishRun('r2', 'ws:w1');
    vi.runAllTimers();
    expect(store.getState().inbox).toHaveLength(1);
    expect(desktop).toHaveBeenCalledTimes(1);
  });
});

describe('the Beluga network: messages from friends and groups', () => {
  type Net = DomainState['network'];
  const selfNet = { peerId: 'me'.padEnd(32, 'x'), name: 'kay', presence: { state: 'online' as const }, appearOffline: false };
  const msg = (id: string, conversation: string, text: string, extra: Partial<Net['messages'][string][number]> = {}) => ({ id, conversation, from: 'b'.padEnd(32, 'x'), name: 'bob', text, ts: 1_000_000, mine: false, ...extra });
  const on = (messages: Net['messages'] = {}, self = selfNet): DomainState => ({
    ...base(),
    network: { enabled: true, self, friends: [], groups: [{ id: 'g1', name: 'launch', members: [], admin: false, active: true, unread: 0, requests: [], createdAt: 0 }], invitations: [], pendingJoins: [], messages },
  });
  const withMessages = (s: DomainState, messages: Net['messages']): DomainState => ({ ...s, network: { ...s.network, messages } });

  it('is quiet (inbox only) on Do Not Disturb or while appearing offline', () => {
    const dnd = on({}, { ...selfNet, presence: { state: 'dnd' } as never });
    expect(detectNotices(dnd, withMessages(dnd, { 'dm:b': [msg('1', 'dm:b', 'hi')] }), 1_000_000)[0]).toMatchObject({ quiet: true });
    const hidden = on({}, { ...selfNet, appearOffline: true });
    expect(detectNotices(hidden, withMessages(hidden, { 'dm:b': [msg('1', 'dm:b', 'hi')] }), 1_000_000)[0]).toMatchObject({ quiet: true });
  });
});

describe('a task comment that mentions you (BLG-419)', () => {
  const NOW = 10_000_000;
  const task: Issue = {
    id: 'i7',
    key: 'KLD-7',
    number: 7,
    projectId: 'p1',
    title: 'Login form',
    status: 'todo',
    priority: 'none',
    labels: [],
    blockedBy: [],
    related: [],
    rank: 0,
    brief: {},
    revisions: [],
    worktrees: [],
    proof: [],
    activity: [],
    createdAt: 0,
    updatedAt: 0,
    createdBy: { kind: 'beluga' },
    origin: 'manual',
  };
  const comment = (id: string, body: string, by: Issue['activity'][number]['by'] = { kind: 'person', id: 'b', name: 'bob' }, at = NOW) => ({ id, at, by, kind: 'comment' as const, text: 'commented', body });
  const board = (s: DomainState, i: Issue): DomainState => apply(s, { type: 'board_issue', issue: i });
  const start = (): DomainState => apply(base(), { type: 'identity', selfId: 'me', isHost: false }, { type: 'board_init', state: { enabled: true, issues: [task], projects: {}, autoTasks: false } });

  it('stays quiet for your own comments, Claude’s notes, someone else’s name and old comments', () => {
    const prev = start();
    const next = board(prev, {
      ...task,
      activity: [
        comment('a1', '@kay note to self', { kind: 'person', id: 'me', name: 'kay' }),
        { ...comment('a2', '@kay done'), kind: 'note' as const },
        comment('a3', '@kayla look'),
        comment('a4', '@kay old', undefined, NOW - 13 * 60 * 60_000),
      ],
    });
    expect(detectNotices(prev, next, NOW)).toEqual([]);
  });
});
