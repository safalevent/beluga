import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store, initialState, reduce, type Action, type DomainState } from '../src/core/store.js';
import { AttentionRegistry } from '../src/core/attention.js';
import { ClientStore } from '../src/client/client-store.js';
import { type DesktopNote, Notifier, detectNotices, enabled } from '../src/core/notify.js';
import { HANDLERS } from '../src/ipc/handlers.js';
import { parseArgs } from '../src/ipc/api.js';
import type { Session } from '../src/core/session.js';
import { NotifySettings } from '../src/shared/settings-schema.js';
import { dndActive } from '../src/shared/quiet.js';
import { badgeCount, foldPlanNotices } from '../src/ui/notice-models.js';
import type { PeerInfo } from '../src/protocol.js';
import type { Project } from '../src/workspaces/types.js';
import type { Notice } from '../src/core/work-store.js';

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

// ---------------------------------------------------------------- the inbox: read, unread, clear

describe('inbox API', () => {
  const session = (): Session => ({ store: new Store(apply(initialState('r'), { type: 'notice_add', notice: { kind: 'done', title: 'a', body: '' } }, { type: 'notice_add', notice: { kind: 'done', title: 'b', body: '' } })) }) as unknown as Session;

  it('clears one, or all, and marks one unread', () => {
    const s = session();
    HANDLERS['inbox.clear'](s, ...parseArgs('inbox.clear', [{ id: 2 }]));
    expect(s.store.getState().inbox.map((n) => n.title)).toEqual(['a']);
    HANDLERS['inbox.read'](s, ...parseArgs('inbox.read', [{ id: 1 }]));
    HANDLERS['inbox.unread'](s, ...parseArgs('inbox.unread', [1]));
    expect(s.store.getState().inbox[0]?.read).toBe(false);
    HANDLERS['inbox.clear'](s, ...parseArgs('inbox.clear', []));
    expect(s.store.getState().inbox).toEqual([]);
  });
});

// ---------------------------------------------------------------- what is worth a notice

describe('detectNotices: mentions and messages', () => {
  it('announces someone mentioning you by name, anywhere in the message', () => {
    const s = base();
    expect(detectNotices(s, apply(s, chat('c1', 'b', 'nice work @KAY, can you look?')))).toEqual([
      { kind: 'mentions', tag: 'mention', title: 'bob mentioned you in the group chat', body: 'nice work @KAY, can you look?', channel: 'room' },
    ]);
    expect(detectNotices(s, apply(s, chat('c2', 'b', '@kay', { channel: 'ws:w1' })))[0]).toMatchObject({ title: 'bob mentioned you in add-auth', channel: 'ws:w1' });
  });

  it('ignores names that only start like yours, e-mail addresses, and plain chat', () => {
    const s = base();
    for (const text of ['@kayla hi', 'mail me at x@kay.dev', 'kay, hi', 'hi all']) expect(detectNotices(s, apply(s, chat('c1', 'b', text)))).toEqual([]);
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

describe('enabled', () => {
  it('reads the new toggles, and treats a missing one as on', () => {
    const prefs = NotifySettings.parse({ mentions: false });
    expect(enabled(prefs, 'mentions')).toBe(false);
    expect(enabled(prefs, 'background')).toBe(true);
    expect(enabled({ ...prefs, background: undefined } as unknown as NotifySettings, 'background')).toBe(true);
  });
});

// ---------------------------------------------------------------- Do Not Disturb

describe('Do Not Disturb', () => {
  const at = (day: number, h: number, m = 0): number => new Date(2026, 9, day, h, m).getTime();

  it('is on until its time, then off by itself', () => {
    const n = { dnd: { until: at(18, 15) } };
    expect(dndActive(n, at(18, 14, 59))).toBe(true);
    expect(dndActive(n, at(18, 15))).toBe(false);
    expect(dndActive({ dnd: {} }, at(30, 1))).toBe(true);
    expect(dndActive({ dnd: null }, at(18, 14))).toBe(false);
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

  it('"only when Beluga isn\'t in front" waits until no screen is in front', () => {
    start(apply(base(), notify({ onlyAway: true })));
    screen.dispatch({ type: 'view', view: { kind: 'overview' } });
    finish('r1');
    vi.runAllTimers();
    expect(store.getState().inbox).toHaveLength(1);
    expect(desktop).not.toHaveBeenCalled();
    screen.dispatch({ type: 'away', away: true });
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

describe('notice models', () => {
  it('the badge counts unread notices and what waits without one', () => {
    let s = apply(base(), { type: 'approval_add', approval: { id: 'a1', kind: 'tool', title: 't', detail: '' } });
    expect(badgeCount(s)).toBe(1);
    s = apply(s, { type: 'notice_add', notice: { kind: 'needsYou', tag: 'approval', ref: 'a1', title: 't', body: '' } }, { type: 'notice_add', notice: { kind: 'done', title: 'd', body: '' } });
    expect(badgeCount(s)).toBe(2);
    s = apply(s, { type: 'notice_read' });
    expect(badgeCount(s)).toBe(1);
  });
});

describe('foldPlanNotices', () => {
  const n = (id: number, over: Partial<Notice> = {}): Notice => ({ id, kind: 'done', title: `n${id}`, body: '', ts: id, read: true, ...over });

  it("folds a plan's task news under the plan where the newest is; its milestones and questions stay rows", () => {
    const list = [n(5, { plan: 'p' }), n(4), n(3, { plan: 'p', kind: 'pr' }), n(2, { plan: 'p', tag: 'milestone' }), n(1, { plan: 'p', kind: 'needsYou', tag: 'question' })];
    expect(foldPlanNotices(list).map((e) => (e.kind === 'one' ? e.notice.id : `plan:${e.notices.map((x) => x.id).join(',')}`))).toEqual(['plan:5,3', 4, 2, 1]);
  });
});
