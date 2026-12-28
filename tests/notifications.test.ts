import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store, initialState, reduce, type Action, type DomainState } from '../src/core/store.js';
import { AttentionRegistry } from '../src/core/attention.js';
import { ClientStore } from '../src/client/client-store.js';
import { type DesktopNote, Notifier, detectNotices } from '../src/core/notify.js';
import { NotifySettings } from '../src/shared/settings-schema.js';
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
const base = (peers: PeerInfo[] = [me, bob, cat]): DomainState =>
  apply(initialState('room'), { type: 'status', status: 'connected' }, { type: 'peers', peers }, { type: 'welcome', self: me }, { type: 'projects', projects: [project] });
const chat = (id: string, from: string, text: string, opts: { channel?: string; byAgent?: boolean; ts?: number } = {}): Action => ({
  type: 'chat',
  id,
  from,
  text,
  ts: opts.ts ?? 10,
  byAgent: opts.byAgent ?? false,
  ...(opts.channel ? { channel: opts.channel } : {}),
});
const run = (event: 'started' | 'sub' | 'done', text = '', channel = 'ws:w1'): Action => ({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event, text, ts: 1, channel });
const notify = (patch: Partial<NotifySettings>): Action => ({ type: 'prefs', prefs: { notify: { ...NotifySettings.parse({}), ...patch } } });

// ---------------------------------------------------------------- what is worth a notice

describe('detectNotices: mentions and messages', () => {
  it('announces someone mentioning you by name, anywhere in the message', () => {
    const s = base();
    expect(detectNotices(s, apply(s, chat('c1', 'b', 'nice work @KAY, can you look?')))).toEqual([
      { kind: 'mentions', tag: 'mention', title: 'bob mentioned you in the group chat', body: 'nice work @KAY, can you look?', channel: 'room' },
    ]);
    expect(detectNotices(s, apply(s, chat('c2', 'b', '@kay', { channel: 'ws:w1' })))[0]).toMatchObject({ title: 'bob mentioned you in add-auth', channel: 'ws:w1' });
  });

  it('ignores your own messages, Claude speaking, history arriving, and before you are in', () => {
    const s = base([me, bob]);
    expect(detectNotices(s, apply(s, chat('c1', 'me', 'hi @kay')))).toEqual([]);
    expect(detectNotices(s, apply(s, chat('c1', 'b', '@kay done', { byAgent: true })))).toEqual([]);
    const burst = apply(s, chat('h1', 'b', '@kay 1'), chat('h2', 'b', '@kay 2'), chat('h3', 'b', '@kay 3'), chat('h4', 'b', '@kay 4'));
    expect(detectNotices(s, burst)).toEqual([]);
    const notIn = apply(initialState('room'), { type: 'peers', peers: [me, bob] });
    expect(detectNotices(notIn, apply(notIn, chat('c1', 'b', '@kay')))).toEqual([]);
  });
});

// ---------------------------------------------------------------- the Notifier with these settings

describe('Notifier settings', () => {
  let store: Store;
  let screen: ClientStore;
  let desktop: ReturnType<typeof vi.fn<(n: DesktopNote) => void>>;
  let notifier: Notifier;

  const start = (state: DomainState): void => {
    store = new Store(state);
    const attention = new AttentionRegistry(store);
    desktop = vi.fn<(n: DesktopNote) => void>();
    notifier = new Notifier({ store, desktop });
    screen = new ClientStore(store, (a) => attention.set('screen', a));
  };
  const finish = (requestId: string, channel = 'ws:w1'): void => {
    store.dispatch({ ...(run('started', '', channel) as Extract<Action, { type: 'agent_event' }>), requestId });
    store.dispatch({ ...(run('done', 'ok', channel) as Extract<Action, { type: 'agent_event' }>), requestId });
  };

  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 9, 18, 14).getTime() }));
  afterEach(() => {
    notifier?.stop();
    vi.useRealTimers();
  });

  it('Do Not Disturb keeps the desktop quiet but fills the inbox, until it ends', () => {
    start(apply(base(), notify({ dnd: { until: Date.now() + 3_600_000 } })));
    finish('r1');
    vi.runAllTimers();
    expect(store.getState().inbox).toHaveLength(1);
    expect(desktop).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 3_600_000);
    finish('r2');
    vi.runAllTimers();
    expect(desktop).toHaveBeenCalledTimes(1);
  });

  it('answering an approval reads its notice', () => {
    start(base());
    store.dispatch({ type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 'Run npm test?', detail: '' } });
    store.dispatch({ type: 'question_add', question: { qid: 'q1', requestId: 'r1', owner: 'me', channel: 'ws:w1', picked: {}, question: { kind: 'plan', plan: 'x' } } });
    expect(store.getState().inbox.map((n) => [n.ref, n.read])).toEqual([
      ['q1', false],
      ['a1', false],
    ]);
    store.dispatch({ type: 'approval_remove', id: 'a1' });
    expect(store.getState().inbox.map((n) => [n.ref, n.read])).toEqual([
      ['q1', false],
      ['a1', true],
    ]);
  });
});

