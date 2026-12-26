import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type NoticeEvent, Notifier } from '../src/core/notify.js';
import { type DomainState, type LogItem, Store, initialState } from '../src/core/store.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { triageAsMember, triageInChat } from '../src/core/triage/guests.js';
import { TriageService } from '../src/core/triage/service.js';
import type { Issue } from '../src/core/board/model.js';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import { categoryOf, triageKey } from '../src/core/triage/model.js';
import { NO_SORTING, type Sorting } from '../src/shared/sorting.js';
import { laterUntil, mutedChat, triageFacts } from '../src/core/triage/facts.js';
import { encodeFailure } from '../src/shared/run-failure.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import type { WorktreeEvent } from '../src/core/workspace-controller.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const CH = 'ws:w1';

const ws = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: '/tmp/app', name: id, path: `/tmp/app-${id}`, kind: 'worktree', createdAt: NOW - HOUR, external: false, ...more }) as Workspace;
const project = (...workspaces: Workspace[]): Project => ({ id: 'p1', name: 'app', root: '/tmp/app', base: 'main', workspaces }) as Project;
const me = { peerId: 'me', name: 'rob' } as NonNullable<DomainState['self']>;
const question = (qid: string, channel = CH): PendingQuestion => ({ qid, requestId: qid, owner: 'me', channel, picked: {}, question: { kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } });

let dir: string;
let file: string;
let notices: NoticeEvent[];
let services: TriageService[];

function makeStore(on = true, projects: readonly Project[] = [project(ws('w1'), ws('w2'))]): Store {
  const store = new Store({ ...initialState('room', 'ask', { chatCategories: on }), projects, self: me, selfId: 'me' });
  return store;
}

function start(store: Store, history: (id: string) => readonly LogItem[] = () => []): TriageService {
  const service = new TriageService({ store, file, notify: (e) => notices.push(e), history, now: () => Date.now() });
  services.push(service);
  return service;
}

const category = (store: Store, key = CH) => categoryOf(store.getState().triage[key], triageFacts(store.getState(), key));
const chat = (store: Store, from: string, text: string, more: { byAgent?: boolean; channel?: string } = {}) => store.dispatch({ type: 'chat', id: `c${Date.now()}${text}`, from, text, ts: Date.now(), byAgent: more.byAgent ?? false, channel: more.channel ?? CH });
const run = (store: Store, event: 'started' | 'text' | 'done' | 'error', requestId = 'r1', channel = CH) => store.dispatch({ type: 'agent_event', owner: 'me', requestId, requester: 'me', event, text: 'hi', ts: Date.now(), channel });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  dir = mkdtempSync(path.join(os.tmpdir(), 'triage-'));
  file = path.join(dir, 'triage.json');
  notices = [];
  services = [];
});

afterEach(() => {
  for (const s of services) s.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('saving', () => {
  it('state survives a restart', () => {
    const store = makeStore();
    const service = start(store);
    service.settle(CH);
    service.snooze('ws:w2', NOW + HOUR);
    service.stop();

    const again = makeStore();
    start(again);
    expect(again.getState().triage[CH]?.settled?.why).toBe('you');
    expect(again.getState().triage['ws:w2']?.snoozed?.until).toBe(NOW + HOUR);
  });

  it('removes entries of deleted conversations at load, and keeps a friend’s chat', () => {
    writeFileSync(file, JSON.stringify({ chats: { [CH]: { lastAt: 1 }, 'ws:gone': { lastAt: 1 }, 'ws:friend': { lastAt: 1, shared: true } } }));
    const store = makeStore();
    start(store);
    expect(Object.keys(store.getState().triage).sort()).toEqual(['ws:friend', CH, 'ws:w2']);
  });

  it('waits for the projects before it removes anything', () => {
    writeFileSync(file, JSON.stringify({ chats: { [CH]: { settled: { at: 1, why: 'you' } }, 'ws:gone': { lastAt: 1 } } }));
    const store = makeStore(true, []);
    start(store);
    expect(store.getState().triage[CH]).toBeDefined();
    store.dispatch({ type: 'projects', projects: [project(ws('w1'))] });
    expect(store.getState().triage['ws:gone']).toBeUndefined();
    expect(store.getState().triage[CH]?.settled?.why).toBe('you');
  });

  it('a broken file or record costs only itself', () => {
    writeFileSync(file, '{ nope');
    const one = makeStore();
    start(one);
    expect(one.getState().triage[CH]?.settled).toBeUndefined();

    writeFileSync(file, JSON.stringify({ chats: { [CH]: { settled: { at: 'x' } }, 'ws:w2': { settled: { at: 1, why: 'idle' } } } }));
    const two = makeStore();
    start(two);
    expect(two.getState().triage[CH]?.settled).toBeUndefined();
    expect(two.getState().triage['ws:w2']?.settled?.why).toBe('idle');
  });
});

describe('the setting', () => {
  it('off: no transition, no file and no timer', () => {
    const store = makeStore(false);
    const service = start(store);
    expect(vi.getTimerCount()).toBe(0);
    chat(store, 'bob', 'hi @rob');
    run(store, 'started');
    run(store, 'done');
    store.dispatch({ type: 'question_add', question: question('q1') });
    vi.advanceTimersByTime(10 * 60_000);
    expect(store.getState().triage).toEqual({});
    expect(existsSync(file)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(notices).toEqual([]);
    expect(() => service.settle(CH)).toThrow(/off/);
    expect(() => service.unsettle(CH)).toThrow(/off/);
    expect(() => service.setAutoSettle(CH, false)).toThrow(/off/);
  });

  it('off: Remind Me Later still works, and only what ends it reaches the record', () => {
    const store = makeStore(false);
    const service = start(store);
    service.snooze(CH, NOW + HOUR);
    vi.advanceTimersByTime(1_500);
    expect(JSON.parse(readFileSync(file, 'utf8')).chats[CH].snoozed.until).toBe(NOW + HOUR);
    // Another chat's news writes nothing, and nothing settles.
    chat(store, 'bob', 'hi', { channel: 'ws:w2' });
    run(store, 'started', 'r2', 'ws:w2');
    run(store, 'done', 'r2', 'ws:w2');
    expect(store.getState().triage['ws:w2']).toBeUndefined();
    // Its time comes: one reminder.
    vi.advanceTimersByTime(HOUR);
    expect(store.getState().triage[CH]?.snoozed).toBeUndefined();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'needsYou', tag: 'woke', title: 'Reminder: w1', body: 'You asked to be reminded about it', channel: CH });
    // Nothing put off: no timer.
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('messages and turns', () => {
  const settled = (store: Store, service: TriageService) => {
    service.settle(CH);
    expect(category(store)).toBe('settled');
  };

  it('own message and turn start move a settled chat to Working', () => {
    const store = makeStore();
    settled(store, start(store));
    chat(store, 'me', 'go on');
    expect(store.getState().triage[CH]?.settled).toBeUndefined();
    run(store, 'started');
    expect(category(store)).toBe('working');
  });

  it('a new question leaves a snooze till its time; then the chat needs you (BLG-74)', () => {
    const store = makeStore();
    store.dispatch({ type: 'question_add', question: question('q1') });
    const service = start(store);
    service.snooze(CH, NOW + HOUR);
    expect(store.getState().triage[CH]?.snoozed?.seen).toEqual(['q1']);
    expect(category(store)).toBe('snoozed');
    store.dispatch({ type: 'question_add', question: question('q2') });
    expect(store.getState().triage[CH]?.snoozed?.until).toBe(NOW + HOUR);
    expect(category(store)).toBe('snoozed');
    vi.advanceTimersByTime(HOUR);
    expect(store.getState().triage[CH]?.snoozed).toBeUndefined();
    expect(store.getState().triage[CH]?.backAt).toBe(NOW + HOUR);
    expect(triageFacts(store.getState(), CH).handRaised).toBe(true);
    expect(category(store)).toBe('active');
  });

  it('a run that fails after the snooze leaves it till its time; an older failure raises no hand', () => {
    const store = makeStore();
    run(store, 'started');
    run(store, 'error');
    vi.setSystemTime(NOW + 1_000);
    start(store).snooze(CH, NOW + HOUR);
    run(store, 'text', 'r0', 'ws:w2');
    expect(category(store)).toBe('snoozed');
    vi.setSystemTime(NOW + 2_000);
    run(store, 'started', 'r2');
    run(store, 'error', 'r2');
    expect(triageFacts(store.getState(), CH).handRaised).toBe(true);
    expect(category(store)).toBe('snoozed');
  });

  it('a usage-limit stop leaves a snooze, with auto-continue on or off', () => {
    const limit = (store: Store, requestId: string) => {
      run(store, 'started', requestId);
      store.dispatch({ type: 'agent_event', owner: 'me', requestId, requester: 'me', event: 'error', text: encodeFailure({ kind: 'usage_limit', detail: 'limit' }, NOW), ts: Date.now(), channel: CH });
    };
    const store = makeStore();
    start(store).snooze(CH, NOW + HOUR);
    vi.setSystemTime(NOW + 500);
    limit(store, 'r1');
    expect(category(store)).toBe('snoozed');

    const off = makeStore();
    off.dispatch({ type: 'prefs', prefs: { autoContinue: false } });
    start(off).snooze(CH, NOW + HOUR);
    vi.setSystemTime(NOW + 1_000);
    limit(off, 'r2');
    expect(triageFacts(off.getState(), CH).handRaised).toBe(true);
    expect(category(off)).toBe('snoozed');
  });
});

describe('the wake timer', () => {
  it('a snooze longer than the idle days wakes to Active with Back, and the idle days start again', () => {
    const store = makeStore();
    const service = start(store);
    store.dispatch({ type: 'projects', projects: store.getState().projects });
    service.snooze(CH, NOW + 7 * 24 * HOUR);
    vi.advanceTimersByTime(7 * 24 * HOUR + 2 * 60_000);
    expect(category(store)).toBe('active');
    expect(store.getState().triage[CH]?.backAt).toBeDefined();
    expect(notices).toHaveLength(1);
    vi.advanceTimersByTime(4 * 24 * HOUR);
    expect(category(store)).toBe('settled');
  });

  it('ends a snooze on time, with Back and one notice', () => {
    const store = makeStore();
    start(store).snooze(CH, NOW + 45_000);
    vi.advanceTimersByTime(44_000);
    expect(category(store)).toBe('snoozed');
    vi.advanceTimersByTime(2_000);
    expect(category(store)).toBe('active');
    expect(store.getState().triage[CH]?.backAt).toBe(NOW + 45_000);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'needsYou', tag: 'woke', channel: CH });
    vi.advanceTimersByTime(120_000);
    expect(notices).toHaveLength(1);
  });

  it('a snooze that ended while the daemon was stopped wakes at startup, with one notice', () => {
    writeFileSync(file, JSON.stringify({ chats: { [CH]: { snoozed: { at: NOW - 2 * HOUR, until: NOW - HOUR, seen: [] }, lastAt: NOW - 3 * HOUR } } }));
    const store = makeStore();
    start(store);
    expect(store.getState().triage[CH]?.snoozed).toBeUndefined();
    expect(store.getState().triage[CH]?.backAt).toBe(NOW);
    expect(notices).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(notices).toHaveLength(1);
  });
});

describe('Remind Me Later from before BLG-770', () => {
  const forgot: string[][] = [];
  const startWith = (store: Store): TriageService => {
    const service = new TriageService({ store, file, notify: (e) => notices.push(e), history: () => [], now: () => Date.now(), forgetReminders: (ids) => forgot.push([...ids]) });
    services.push(service);
    return service;
  };
  beforeEach(() => void forgot.splice(0));

  it('a time still ahead becomes a snooze, once, and is cleared on the worktree', () => {
    for (const on of [true, false]) {
      forgot.splice(0);
      rmSync(file, { force: true });
      const at = Date.now() + HOUR;
      const store = makeStore(on, [project(ws('w1', { remindAt: at }), ws('w2'), ws('old', { remindAt: at, archived: true }))]);
      startWith(store);
      expect(store.getState().triage[CH]?.snoozed?.until).toBe(at);
      expect(forgot).toEqual([['w1', 'old']]);
      // The record still says so until the clear publishes: carried once.
      store.dispatch({ type: 'projects', projects: store.getState().projects });
      expect(forgot).toHaveLength(1);
      vi.advanceTimersByTime(HOUR + 1_000);
      expect(notices.at(-1)).toMatchObject({ title: 'Reminder: w1', channel: CH });
    }
  });

  it('one that came due while Beluga was closed reminds you at start', () => {
    const store = makeStore(false, [project(ws('w1', { remindAt: NOW - HOUR }), ws('w2'))]);
    startWith(store);
    vi.advanceTimersByTime(1);
    expect(store.getState().triage[CH]?.snoozed).toBeUndefined();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: 'Reminder: w1' });
  });

  it('keeps a snooze you set since', () => {
    writeFileSync(file, JSON.stringify({ chats: { [CH]: { snoozed: { at: NOW, until: NOW + 5 * HOUR, seen: [] } } } }));
    const store = makeStore(true, [project(ws('w1', { remindAt: NOW + HOUR }), ws('w2'))]);
    startWith(store);
    expect(store.getState().triage[CH]?.snoozed?.until).toBe(NOW + 5 * HOUR);
    expect(forgot).toEqual([['w1']]);
  });
});

describe('notifications', () => {
  const inbox = (store: Store) => store.getState().inbox.map((n) => n.title);

  const unread = (store: Store) => store.getState().inbox.filter((n) => !n.read).map((n) => n.title);

  for (const on of [true, false]) {
    it(`a turn finishing in a chat put off till later is quiet (already read, no desktop); a question in it too (BLG-74), unless Mute Chats in Later is off (categories ${on ? 'on' : 'off'})`, () => {
      const store = makeStore(on);
      const desktop: string[] = [];
      const notifier = new Notifier({ store, desktop: (n) => desktop.push(n.title) });
      start(store).snooze(CH, NOW + HOUR);
      run(store, 'started');
      run(store, 'done');
      vi.advanceTimersByTime(5_000);
      expect(inbox(store)).toHaveLength(1);
      expect(unread(store)).toEqual([]);
      expect(desktop).toEqual([]);
      store.dispatch({ type: 'question_add', question: question('q1') });
      vi.advanceTimersByTime(5_000);
      expect(unread(store)).toEqual([]);
      expect(desktop).toEqual([]);
      store.dispatch({ type: 'prefs', prefs: { notify: { ...store.getState().prefs.notify, muteLater: false } } });
      store.dispatch({ type: 'question_add', question: question('q2') });
      expect(unread(store)).toHaveLength(1);
      notifier.stop();
    });
  }
});

describe('the API', () => {
  it('refuses a snooze in the past and settling a working chat', () => {
    const store = makeStore();
    const service = start(store);
    expect(() => service.snooze(CH, NOW - 1)).toThrow(/future/);
    run(store, 'started');
    expect(() => service.settle(CH)).toThrow(/working/);
  });
});

describe('auto-settle', () => {
  const DAY = 24 * HOUR;
  const pr = (number: number, state: 'OPEN' | 'CLOSED' | 'MERGED') => ({ number, url: 'u', state, title: 't', draft: false, checks: 'none' as const });
  const setPr = (store: Store, number: number, state: 'OPEN' | 'CLOSED' | 'MERGED' = 'MERGED', id = 'w1') => store.dispatch({ type: 'pr', id, pr: pr(number, state) });

  describe('on merge', () => {
    it('a PR that becomes MERGED settles the chat with its number', () => {
      const store = makeStore();
      start(store);
      setPr(store, 7, 'OPEN');
      expect(category(store)).toBe('active');
      setPr(store, 7);
      expect(store.getState().triage[CH]?.settled).toEqual({ at: NOW, why: 'pr_merged', pr: 7 });
      expect(store.getState().triage[CH]?.settledPr).toBe(7);
    });

    it('a merge during a turn settles the chat when the turn ends', () => {
      const store = makeStore();
      start(store);
      run(store, 'started');
      setPr(store, 7);
      expect(category(store)).toBe('working');
      run(store, 'done');
      expect(category(store)).toBe('settled');
    });

    it('after Un-settle the same PR does not settle again; a new number does', () => {
      const store = makeStore();
      const service = start(store);
      setPr(store, 7);
      service.unsettle(CH);
      setPr(store, 7);
      run(store, 'started');
      run(store, 'done');
      vi.advanceTimersByTime(2 * 60_000);
      expect(category(store)).toBe('active');
      setPr(store, 8);
      expect(store.getState().triage[CH]?.settled?.pr).toBe(8);
    });

    it('a PR you continued past does not settle', () => {
      const store = makeStore(true, [project(ws('w1', { prDone: 7 }))]);
      start(store);
      setPr(store, 7);
      expect(category(store)).toBe('active');
    });

    it('a restart and the first enable settle what merged meanwhile', () => {
      const store = makeStore(false);
      setPr(store, 7);
      start(store);
      expect(store.getState().triage).toEqual({});
      store.dispatch({ type: 'prefs', prefs: { chatCategories: true } });
      expect(category(store)).toBe('settled');
    });
  });

  describe('a plan row', () => {
    const KEY = 'plan:p';
    const HOME = 'ws:home';
    const body = normalizeBody({ title: 'P', goal: 'g', milestones: [{ id: 'one', title: 'One', tasks: [{ id: 'a', title: 'A', issueId: 'ia' }] }] });
    const plan = (over: Partial<Plan> = {}): Plan => ({ id: 'p', defaultProject: 'p1', perRepo: true, home: HOME, status: 'active', body, draftRev: 1, autonomy: 'gated', maxParallel: 3, paused: false, testsAt: 'end', runs: {}, activity: [], createdAt: 0, updatedAt: 0, ...over });
    const issue = { id: 'ia', key: 'X-1', number: 1, projectId: 'p1', title: 'A', status: 'in_progress', priority: 'medium', labels: [], blockedBy: [], related: [], rank: 0, brief: {}, revisions: [], worktrees: ['w1'] } as unknown as Issue;
    const planStore = (on = true, over: Partial<Plan> = {}): Store => {
      const base = makeStore(on, [project(ws('w1'), ws('home'))]).getState();
      return new Store({ ...base, board: { ...base.board, issues: [issue] }, plans: { ...base.plans, plans: [plan(over)] } });
    };
    /** Every milestone passed, so the plan is done, and its own PR merged: how it really looks when that PR merges. */
    const merged = (store: Store, number = 9) => store.dispatch({ type: 'plan_put', plan: plan({ status: 'done', along: { p1: { pr: pr(number, 'MERGED') } }, shipped: { at: 1, how: 'pr', number } }) });

    it('the plan’s own PR merging settles the row with its number', () => {
      const store = planStore();
      start(store);
      store.dispatch({ type: 'plan_put', plan: plan({ along: { p1: { pr: pr(9, 'OPEN') } } }) });
      expect(store.getState().triage[KEY]?.settled).toBeUndefined();
      merged(store);
      expect(store.getState().triage[KEY]?.settled).toEqual({ at: NOW, why: 'pr_merged', pr: 9 });
      expect(store.getState().triage[KEY]?.settledPr).toBe(9);
    });

    it('a task worktree’s PR merging leaves the plan row unsettled', () => {
      const store = planStore();
      start(store);
      setPr(store, 7);
      vi.advanceTimersByTime(2 * 60_000);
      expect(store.getState().triage[KEY]?.settled).toBeUndefined();
      expect(store.getState().triage[CH]).toBeUndefined();
    });
  });

  describe('merged here', () => {
    const merged = (store: Store) => {
      let emit: (e: { kind: 'merged'; id: string }) => void = () => undefined;
      const service = new TriageService({ store, file, notify: (e) => notices.push(e), history: () => [], onWorktree: (l) => ((emit = l), () => undefined) });
      services.push(service);
      return { service, merge: () => emit({ kind: 'merged', id: 'w1' }) };
    };

    it('settles the chat with why merged_here', () => {
      const store = makeStore();
      merged(store).merge();
      expect(store.getState().triage[CH]?.settled?.why).toBe('merged_here');
    });
  });

  describe('idle', () => {
    const idleStore = () => {
      const store = makeStore();
      const service = start(store);
      return { store, service };
    };
    const pass = (days = 4) => {
      vi.setSystemTime(NOW + days * DAY);
      vi.advanceTimersByTime(61_000);
    };

    it('settles after N days with why idle', () => {
      const { store } = idleStore();
      pass();
      expect(store.getState().triage[CH]?.settled?.why).toBe('idle');
    });

    it('not before N days', () => {
      const { store } = idleStore();
      pass(2);
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('a worktree with no known time counts from when the setting turned on, not from 0', () => {
      const store = makeStore(false, [project(ws('w1', { createdAt: 0 }))]);
      start(store);
      store.dispatch({ type: 'prefs', prefs: { chatCategories: true } });
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      expect(store.getState().triage[CH]?.lastAt).toBe(NOW);
      pass(2);
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      pass();
      expect(store.getState().triage[CH]?.settled?.why).toBe('idle');
    });

    it('a saved lastAt of 0 is not a time: it is seeded again', () => {
      writeFileSync(file, JSON.stringify({ chats: { [CH]: { lastAt: 0 } } }));
      const store = makeStore(true, [project(ws('w1', { createdAt: 0 }))]);
      start(store);
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      expect(store.getState().triage[CH]?.lastAt).toBe(NOW);
    });

    it('0 days means never', () => {
      const { store } = idleStore();
      store.dispatch({ type: 'prefs', prefs: { settleIdleDays: 0 } });
      pass(100);
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('a running turn stops it', () => {
      const { store } = idleStore();
      run(store, 'started');
      pass();
      expect(category(store)).toBe('working');
    });

    it('a raised hand stops it', () => {
      const { store } = idleStore();
      store.dispatch({ type: 'question_add', question: question('q1') });
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('unread stops it', () => {
      const { store } = idleStore();
      chat(store, 'bob', 'hello');
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('a snooze stops it', () => {
      const { store, service } = idleStore();
      service.snooze(CH, NOW + 100 * DAY);
      pass();
      expect(category(store)).toBe('snoozed');
    });

    it('holdIdle stops it, until new activity', () => {
      const { store, service } = idleStore();
      service.settle(CH);
      service.unsettle(CH);
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      chat(store, 'me', 'back');
      store.dispatch({ type: 'attention', attention: { shown: [CH], visible: [CH], files: false, front: true } });
      store.dispatch({ type: 'attention', attention: { shown: [], visible: [], files: false, front: true } });
      pass(9);
      expect(store.getState().triage[CH]?.settled?.why).toBe('idle');
    });

    it('a pending Remind Me Later stops it', () => {
      const { store } = idleStore();
      store.dispatch({ type: 'projects', projects: [project(ws('w1', { remindAt: NOW + 7 * DAY }), ws('w2'))] });
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      expect(store.getState().triage['ws:w2']?.settled?.why).toBe('idle');
    });

    it('autoSettle false stops it', () => {
      const { store, service } = idleStore();
      service.setAutoSettle(CH, false);
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('an open PR stops it; a closed one does not', () => {
      const { store } = idleStore();
      setPr(store, 7, 'OPEN');
      pass();
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
      setPr(store, 7, 'CLOSED');
      expect(store.getState().triage[CH]?.settled?.why).toBe('idle');
    });
  });

  describe('archive settled chats', () => {
    let archived: string[];
    const serve = (store: Store) => {
      const service = new TriageService({ store, file, notify: () => undefined, history: () => [], now: () => Date.now(), archive: (id) => (archived.push(id), Promise.resolve(true)) });
      services.push(service);
      return service;
    };
    const archiveStore = () => {
      const store = makeStore();
      return { store, service: serve(store) };
    };
    const after = (days: number) => {
      vi.setSystemTime(NOW + days * DAY);
      vi.advanceTimersByTime(61_000);
    };
    const settledLongAgo = { settled: { at: NOW - 30 * DAY, why: 'you' } };
    beforeEach(() => {
      archived = [];
    });

    it('a chat settled for more than the days (14 by default) is archived', () => {
      const { store, service } = archiveStore();
      expect(store.getState().prefs.archiveSettledDays).toBe(14);
      service.settle(CH);
      after(13);
      expect(archived).toEqual([]);
      after(15);
      expect(archived).toEqual(['w1']);
    });

    it('it is archived once, also while the archive runs', () => {
      const { service } = archiveStore();
      service.settle(CH);
      after(15);
      after(16);
      expect(archived).toEqual(['w1']);
    });

    it('0 days means never', () => {
      const { store, service } = archiveStore();
      store.dispatch({ type: 'prefs', prefs: { archiveSettledDays: 0 } });
      service.settle(CH);
      after(400);
      expect(archived).toEqual([]);
    });

    it('a chat that is not settled stays', () => {
      const { store } = archiveStore();
      store.dispatch({ type: 'prefs', prefs: { settleIdleDays: 0 } });
      after(30);
      expect(archived).toEqual([]);
    });

    it('a chat un-settled before the days stays', () => {
      const { service } = archiveStore();
      service.settle(CH);
      after(10);
      service.unsettle(CH);
      after(30);
      expect(archived).not.toContain('w1');
    });

    it('nothing is archived while the categories are off', () => {
      writeFileSync(file, JSON.stringify({ chats: { [CH]: settledLongAgo } }));
      serve(makeStore(false));
      after(1);
      expect(archived).toEqual([]);
    });

    it('a friend’s chat and a plan’s row are never archived', () => {
      writeFileSync(file, JSON.stringify({ chats: { 'ws:f1': { ...settledLongAgo, shared: true }, 'plan:p': settledLongAgo } }));
      const base = makeStore().getState();
      const plan = { id: 'p', defaultProject: 'p1', home: 'ws:w1', status: 'done', body: normalizeBody({ title: 'P', goal: 'g', milestones: [] }), draftRev: 1, autonomy: 'gated', maxParallel: 3, paused: false, testsAt: 'end', runs: {}, activity: [], createdAt: 0, updatedAt: 0 } as Plan;
      serve(new Store({ ...base, shared: [{ id: 'f1' }] as unknown as DomainState['shared'], plans: { ...base.plans, plans: [plan] } }));
      after(1);
      expect(archived).toEqual([]);
    });

    it('a chat you restore is not archived again: it is back in the Inbox', () => {
      const store = makeStore();
      let tell: (event: WorktreeEvent) => void = () => undefined;
      const service = new TriageService({ store, file, notify: () => undefined, history: () => [], now: () => Date.now(), archive: (id) => (archived.push(id), Promise.resolve(true)), onWorktree: (l) => ((tell = l), () => undefined) });
      services.push(service);
      service.settle(CH);
      after(15);
      expect(archived).toEqual(['w1']);
      tell({ kind: 'restored', id: 'w1' });
      expect(category(store)).toBe('active');
      service.stop();
      serve(store);
      after(16);
      expect(archived).toEqual(['w1']);
    });

    it('a chat whose turn runs waits for the turn to end', () => {
      const { store } = archiveStore();
      run(store, 'started');
      // A snoozed chat settled by you keeps settled while its turn runs.
      store.dispatch({ type: 'triage_set', channel: CH, record: { settled: { at: NOW, why: 'you' } } });
      after(15);
      expect(archived).toEqual([]);
      run(store, 'done');
      store.dispatch({ type: 'triage_set', channel: CH, record: { settled: { at: NOW, why: 'you' } } });
      vi.advanceTimersByTime(61_000);
      expect(archived).toEqual(['w1']);
    });
  });
});

describe('a settle the agent asks for (settle_chat)', () => {
  const approval = (id: string, channel = CH) => ({ id, kind: 'tool', title: 'Run it?', detail: '', channel, askedAt: NOW, timeoutMs: HOUR }) as unknown as DomainState['approvals'][number];
  /** The user asked, and the run called the tool in the middle of its turn. */
  function asked(store = makeStore()): { store: Store; service: TriageService } {
    const service = start(store);
    chat(store, 'me', 'settle this chat');
    run(store, 'started');
    vi.advanceTimersByTime(10);
    service.settleAfterRun(CH, { run: 'r1', turn: 'r1' });
    return { store, service };
  }
  const settled = (store: Store, key = CH) => store.getState().triage[key]?.settled;

  it('tool call, final answer, end of turn, settled: and the answer stays unread', () => {
    const { store } = asked();
    expect(category(store)).toBe('working');
    run(store, 'text');
    chat(store, 'me', 'All done.', { byAgent: true });
    expect(settled(store)).toBeUndefined();
    vi.advanceTimersByTime(10);
    run(store, 'done');
    expect(category(store)).toBe('settled');
    expect(settled(store)).toEqual({ at: Date.now(), why: 'you' });
    expect(store.getState().unread[CH]).toBeGreaterThan(0);
    chat(store, 'me', 'A late word', { byAgent: true });
    expect(category(store)).toBe('settled');
  });

  it.each(['me', 'bob'])('a message from %s before the end cancels it', (from) => {
    const { store } = asked();
    chat(store, from, 'wait, one more thing');
    run(store, 'done');
    expect(category(store)).toBe('active');
  });

  it('a turn that fails or is stopped drops it, also for the turn after', () => {
    const { store } = asked();
    run(store, 'error');
    expect(settled(store)).toBeUndefined();
    run(store, 'started', 'r2');
    run(store, 'done', 'r2');
    expect(category(store)).toBe('active');
  });

  it('an approval or a question still open at the end drops it; one answered during the turn does not', () => {
    const { store } = asked();
    store.dispatch({ type: 'question_add', question: question('q1') });
    run(store, 'done');
    expect(category(store)).toBe('active');
    store.dispatch({ type: 'question_remove', qid: 'q1' });
    expect(settled(store)).toBeUndefined();

    const other = asked();
    other.store.dispatch({ type: 'approval_add', approval: approval('a1') });
    other.store.dispatch({ type: 'approval_remove', id: 'a1' });
    run(other.store, 'done');
    expect(category(other.store)).toBe('settled');
  });

  it('a message that waits for the next turn cancels it: not settled between the turns, nor after', () => {
    const { store } = asked();
    store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r2', requester: 'me', event: 'queued', text: 'next', ts: Date.now(), channel: CH });
    run(store, 'done');
    expect(settled(store)).toBeUndefined();
    run(store, 'started', 'r2');
    run(store, 'done', 'r2');
    expect(category(store)).toBe('active');
  });

  it('asked in a turn of its own inside an open run: that turn’s end waits for the run, and its failure drops it', () => {
    const open = (): { store: Store; service: TriageService } => {
      const store = makeStore();
      const service = start(store);
      run(store, 'started', 'r1');
      run(store, 'started', 'r2');
      service.settleAfterRun(CH, { run: 'r1', turn: 'r2' });
      return { store, service };
    };
    const ok = open().store;
    run(ok, 'done', 'r2');
    expect(settled(ok)).toBeUndefined();
    run(ok, 'done', 'r1');
    expect(category(ok)).toBe('settled');

    const bad = open().store;
    run(bad, 'error', 'r2');
    run(bad, 'done', 'r1');
    expect(category(bad)).toBe('active');
  });

  it('says why it can’t: categories off, no category, another run, something open or at work', () => {
    const ids = { run: 'r1', turn: 'r1' };
    const off = start(makeStore(false));
    expect(() => off.settleAfterRun(CH, ids)).toThrow(/categories are off/i);

    const store = makeStore(true, [project(ws('w1'), ws('m', { kind: 'main' }))]);
    const service = start(store);
    expect(() => service.settleAfterRun('ws:m', ids)).toThrow(/no category/);
    expect(() => service.settleAfterRun(CH, ids)).toThrow(/ended/);
    run(store, 'started');
    store.dispatch({ type: 'approval_add', approval: approval('a1') });
    expect(() => service.settleAfterRun(CH, ids)).toThrow(/approval or an answer/);
    store.dispatch({ type: 'approval_remove', id: 'a1' });
    store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r2', requester: 'me', event: 'queued', text: 'next', ts: Date.now(), channel: CH });
    expect(() => service.settleAfterRun(CH, ids)).toThrow(/waits|works/);
    run(store, 'done');
    expect(settled(store)).toBeUndefined();
  });
});

describe('on a factory, where members sort their chats differently', () => {
  // w1 is Ann's, who sorts hers; w2 is Bob's, who doesn't.
  const owners: Record<string, string> = { 'ws:w1': 'ann', 'ws:w2': 'bob' };
  const sorting: Record<string, Sorting> = { ann: { chatCategories: true, settleOnMerge: true, settleIdleDays: 3, archiveSettledDays: 0 }, bob: NO_SORTING };
  const factory = (store: Store): TriageService => {
    const service = new TriageService({ store, file, notify: (e) => notices.push(e), history: () => [], now: () => Date.now(), members: { ownerOf: (c) => owners[c], sortingOf: (c) => sorting[owners[c]!] ?? NO_SORTING } });
    services.push(service);
    return service;
  };
  const settled = (store: Store) => Object.entries(store.getState().triage).flatMap(([k, r]) => (r.settled ? [`${k} ${r.settled.why}`] : []));

  it('each chat settles by itself only as its owner chose, whatever the factory’s own setting says', () => {
    for (const own of [false, true]) {
      const store = makeStore(own);
      factory(store);
      for (const id of ['w1', 'w2']) store.dispatch({ type: 'pr', id, pr: { number: 7, state: 'MERGED', title: 't', url: 'https://x' } } as never);
      expect(settled(store)).toEqual(['ws:w1 pr_merged']);
    }
    const idle = makeStore(false);
    factory(idle);
    vi.setSystemTime(NOW + 4 * 24 * HOUR);
    vi.advanceTimersByTime(61_000);
    expect(settled(idle)).toEqual(['ws:w1 idle']);
  });

  it('a settle by hand is kept over a restart, and news there brings the chat back', () => {
    const first = makeStore(false);
    const service = factory(first);
    service.settle(CH);
    service.stop();
    const store = makeStore(false);
    factory(store);
    expect(category(store)).toBe('settled');
    run(store, 'started');
    expect(store.getState().triage[CH]?.settled).toBeUndefined();
  });

  it('another member’s message leaves the owner’s Remind Me Later; the owner’s own ends it', () => {
    const store = makeStore(false);
    factory(store).snooze(CH, NOW + HOUR);
    const say = (id: string): void => void store.dispatch({ type: 'chat', id: `m-${id}`, from: 'me', text: 'hi', ts: Date.now(), byAgent: false, channel: CH, by: { id, name: id } });
    say('bob');
    expect(category(store)).toBe('snoozed');
    say('ann');
    expect(category(store)).toBe('active');
  });

  describe('a member let in to a chat sorts it for themselves', () => {
    // w1 is Ann's, and lets Cat in. Cat settles on merge and after a day; Ann's settings are above.
    const cats: Sorting = { chatCategories: true, settleOnMerge: true, settleIdleDays: 1, archiveSettledDays: 1 };
    let people: Map<string, readonly string[]>;
    let asker: string | undefined;
    let told: string[];
    let hidden: string | undefined;
    const archived: string[] = [];
    const shared = (store: Store): TriageService => {
      const service = new TriageService({
        store,
        file,
        notify: (e) => notices.push(e),
        notifyMember: (peer, e) => void told.push(`${peer} ${e.tag}`),
        history: () => [],
        archive: async (id) => archived.push(id) > 0,
        now: () => Date.now(),
        members: {
          ownerOf: (c) => owners[c],
          sortingOf: (c) => sorting[owners[c]!] ?? NO_SORTING,
          guests: { people: () => people, sees: (_peer, id) => id !== hidden, sortingFor: (peer) => (peer === 'cat' ? cats : NO_SORTING), asker: () => asker, turnOf: () => asker },
        },
      });
      services.push(service);
      return service;
    };
    const as = (who: string | undefined, fn: () => void): void => {
      asker = who;
      try {
        fn();
      } finally {
        asker = undefined;
      }
    };
    const seen = (store: Store, peer: string) => triageAsMember(store.getState(), peer).triage[CH];
    beforeEach(() => {
      people = new Map([['w1', ['ann', 'cat']], ['w2', ['bob']]]);
      told = [];
      hidden = undefined;
      archived.length = 0;
    });

    it('their Settle, Remind Me Later and the ways back change only their own record, also after a restart', () => {
      const store = makeStore(false);
      const service = shared(store);
      service.syncGuests();
      const anns = store.getState().triage;
      as('cat', () => service.settle(CH));
      expect(seen(store, 'cat')?.settled?.why).toBe('you');
      as('cat', () => service.unsettle(CH));
      expect(seen(store, 'cat')?.settled).toBeUndefined();
      as('cat', () => service.snooze(CH, NOW + HOUR));
      expect(store.getState().triage).toBe(anns);
      as('ann', () => service.settle(CH));
      expect(seen(store, 'cat')?.snoozed).toBeDefined();
      service.stop();
      const again = makeStore(false);
      shared(again);
      expect([seen(again, 'cat')?.snoozed?.until, seen(again, 'ann')?.settled?.why]).toEqual([NOW + HOUR, 'you']);
    });

    it('settles by itself by their settings, and never archives by them', async () => {
      const store = makeStore(false);
      shared(store).syncGuests();
      vi.setSystemTime(NOW + 1.5 * 24 * HOUR);
      vi.advanceTimersByTime(61_000);
      expect([seen(store, 'cat')?.settled?.why, seen(store, 'ann')?.settled]).toEqual(['idle', undefined]);
      vi.setSystemTime(NOW + 2.9 * 24 * HOUR);
      vi.advanceTimersByTime(61_000);
      expect(archived).toEqual([]);
      run(store, 'started');
      expect(seen(store, 'cat')?.settled).toBeUndefined();
    });

    it('their reminder reaches them alone, and waits until they are linked', () => {
      const store = makeStore(false);
      const service = shared(store);
      as('cat', () => service.snooze(CH, NOW + HOUR));
      vi.setSystemTime(NOW + 2 * HOUR);
      vi.advanceTimersByTime(61_000);
      expect([told, seen(store, 'cat')?.snoozed !== undefined]).toEqual([[], true]);
      store.dispatch({ type: 'askers', askers: { cat: true } });
      expect([told, notices, seen(store, 'cat')?.snoozed]).toEqual([['cat woke'], [], undefined]);
    });

    it('the owner’s answer and mute leave their record alone, on a chat with a plan too; their own answer brings it back', () => {
      const store = makeStore(false);
      const service = shared(store);
      as('cat', () => service.snooze(CH, NOW + HOUR));
      const answer = (who: string): void => {
        store.dispatch({ type: 'question_add', question: question(who) });
        as(who, () => store.dispatch({ type: 'question_remove', qid: who }));
      };
      answer('ann');
      expect(seen(store, 'cat')?.snoozed).toBeDefined();
      answer('cat');
      expect(seen(store, 'cat')?.snoozed).toBeUndefined();

      store.dispatch({ type: 'plan_put', plan: { id: 'pl', home: CH, status: 'active', repos: [], body: normalizeBody({ title: 'P', summary: 's' } as never), createdAt: NOW, updatedAt: NOW } as never });
      as('ann', () => service.mute(CH));
      expect(['cat', 'ann'].map((who) => mutedChat(triageAsMember(store.getState(), who), CH))).toEqual([false, true]);
    });

    it('let in to a thread only, its merge settles it for them, and their mute and snooze are its own', () => {
      const store = makeStore(false, [project(ws('w1', { thread: { parent: 'ws:w2' } } as never), ws('w2', { kind: 'chat' }))]);
      people = new Map([['w1', ['bob', 'cat']], ['w2', ['bob']]]);
      hidden = 'w2';
      const service = shared(store);
      service.syncGuests();
      store.dispatch({ type: 'pr', id: 'w1', pr: { number: 7, state: 'MERGED', title: 't', url: 'https://x' } } as never);
      expect(seen(store, 'cat')?.settled?.why).toBe('pr_merged');
      expect(settled(store)).toEqual([]);

      as('bob', () => service.snooze('ws:w2', NOW + HOUR));
      expect(laterUntil(triageInChat(store.getState(), 'cat', CH), CH)).toBeUndefined();
      as('cat', () => (service.snooze(CH, NOW + 2 * HOUR), service.mute(CH)));
      const cats = triageInChat(store.getState(), 'cat', CH);
      expect([laterUntil(cats, CH), mutedChat(cats, CH)]).toEqual([NOW + 2 * HOUR, true]);
      expect(store.getState().triage['ws:w2']).toMatchObject({ snoozed: { until: NOW + HOUR } });
      expect(store.getState().triage['ws:w2']?.muted).toBeUndefined();

      // The settle they ask its agent for doesn't hear the chat they can't see.
      as('cat', () => service.wake(CH));
      run(store, 'started', 'r1');
      run(store, 'started', 'r2', 'ws:w2');
      as('cat', () => service.settleAfterRun(CH, { run: 'r1', turn: 'r1' }));
      run(store, 'text', 'r2', 'ws:w2');
      chat(store, 'me', 'go on', { channel: 'ws:w2' });
      run(store, 'done', 'r1');
      expect(seen(store, 'cat')?.settled?.why).toBe('you');
      expect(store.getState().triage['ws:w2']?.settled).toBeUndefined();
    });

    it('sees only a worktree of a plan: the owner’s mute of the plan is not theirs', () => {
      const body = normalizeBody({ title: 'P', goal: 'g', milestones: [{ id: 'one', title: 'One', tasks: [{ id: 'a', title: 'A', issueId: 'ia' }] }] });
      const plan = { id: 'pl', defaultProject: 'p1', perRepo: true, home: 'ws:w2', status: 'active', body, draftRev: 1, autonomy: 'gated', maxParallel: 3, paused: false, testsAt: 'end', runs: {}, activity: [], createdAt: 0, updatedAt: 0 } as Plan;
      const base = makeStore(false).getState();
      const store = new Store({ ...base, board: { ...base.board, issues: [{ id: 'ia', key: 'X-1', projectId: 'p1', status: 'in_progress', worktrees: ['w1'] } as unknown as Issue] }, plans: { ...base.plans, plans: [plan] } });
      people = new Map([['w1', ['bob', 'cat']], ['w2', ['bob']]]);
      hidden = 'w2';
      const service = shared(store);
      as('bob', () => service.mute('ws:w2'));
      expect(triageKey(store.getState(), CH)).toBe('plan:pl');
      expect(['bob', 'cat'].map((who) => mutedChat(triageInChat(store.getState(), who, CH), CH))).toEqual([true, false]);
    });

    it('becoming the owner keeps how they sorted it', () => {
      const store = makeStore(false);
      const service = shared(store);
      as('ann', () => service.settle(CH));
      as('cat', () => service.snooze(CH, NOW + HOUR));
      owners[CH] = 'cat';
      service.syncGuests();
      owners[CH] = 'ann';
      expect(store.getState().triage[CH]).toMatchObject({ snoozed: { until: NOW + HOUR } });
      expect(store.getState().triage[CH]?.settled).toBeUndefined();
    });

    it('losing the access ends their record; whoever was never let in has none', () => {
      const store = makeStore(false);
      const service = shared(store);
      as('cat', () => service.snooze(CH, NOW + HOUR));
      people = new Map([['w1', ['ann']], ['w2', ['bob']]]);
      service.syncGuests();
      expect(store.getState().guestTriage).toEqual({});
      const before = store.getState().triage;
      for (const who of ['cat', 'bob']) expect(() => as(who, () => service.settle(CH))).toThrow(/let in/);
      expect(store.getState().triage).toBe(before);
    });
  });
});
