import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type NoticeEvent, Notifier, mutedNotice } from '../src/core/notify.js';
import { type DomainState, Store, initialState } from '../src/core/store.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { TriageService } from '../src/core/triage/service.js';
import { type ChatTriage, applyTriage } from '../src/core/triage/model.js';
import { mutedChat } from '../src/core/triage/facts.js';
import { NotifySettings } from '../src/shared/settings-schema.js';
import { unseenNeeds } from '../packages/mac/src/gateway/popup-model.js';
import { freshNeeds, needsYou, pushNeeds } from '../src/companion/needs-you.js';
import { normalizeBody } from '../src/core/plans/edit.js';
import type { Plan } from '../src/core/plans/model.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

/** Mute (BLG-76): a chat's asks stay off the card above the box and quiet everywhere, until you unmute it. */

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const CH = 'ws:w1';

const ws = (id: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId: 'p1', projectRoot: '/tmp/app', name: id, path: `/tmp/app-${id}`, kind: 'worktree', createdAt: NOW - HOUR, external: false, ...more }) as Workspace;
const project = (...workspaces: Workspace[]): Project => ({ id: 'p1', name: 'app', root: '/tmp/app', base: 'main', workspaces }) as Project;
const me = { peerId: 'me', name: 'rob' } as NonNullable<DomainState['self']>;
const question = (qid: string, channel = CH): PendingQuestion => ({ qid, requestId: qid, owner: 'me', channel, picked: {}, question: { kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } });

let dir: string;
let file: string;
let services: TriageService[];

const makeStore = (on = false): Store => new Store({ ...initialState('room', 'ask', { chatCategories: on }), projects: [project(ws('w1'), ws('w2'))], self: me, selfId: 'me' });

function start(store: Store, notify: (e: NoticeEvent) => void = () => undefined): TriageService {
  const service = new TriageService({ store, file, notify, history: () => [], now: () => Date.now() });
  services.push(service);
  return service;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  dir = mkdtempSync(path.join(os.tmpdir(), 'mute-'));
  file = path.join(dir, 'triage.json');
  services = [];
});

afterEach(() => {
  for (const s of services) s.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('the record', () => {
  const muted: ChatTriage = { muted: { at: 1 } };

  it('mute sets it and unmute clears it', () => {
    expect(applyTriage(undefined, { kind: 'mute', at: 1 })).toEqual(muted);
    expect(applyTriage(muted, { kind: 'unmute' })).toEqual({});
  });

  it('nothing else ends it: not a message, an answer, a settle, Later or a raised hand', () => {
    const events = [
      { kind: 'own_message', at: 2 },
      { kind: 'answer', at: 3 },
      { kind: 'settle', at: 4, why: 'you' },
      { kind: 'snooze', at: 5, until: 9, seen: [] },
      { kind: 'wake', at: 6 },
      { kind: 'mention', at: 7 },
      { kind: 'hand_raised', at: 8 },
      { kind: 'unsettle' },
    ] as const;
    const after = events.reduce<ChatTriage>((r, e) => applyTriage(r, e), muted);
    expect(after.muted).toEqual({ at: 1 });
  });
});

describe('the service', () => {
  it('mutes and unmutes with the categories off, and the mute is saved for the next start', () => {
    const store = makeStore(false);
    start(store).mute(CH);
    expect(mutedChat(store.getState(), CH)).toBe(true);
    expect(mutedChat(store.getState(), 'ws:w2')).toBe(false);
    services.pop()!.stop();
    expect(JSON.parse(readFileSync(file, 'utf8')).chats[CH].muted).toEqual({ at: NOW });
    const again = makeStore(false);
    start(again);
    expect(mutedChat(again.getState(), CH)).toBe(true);
    services.at(-1)!.unmute(CH);
    expect(mutedChat(again.getState(), CH)).toBe(false);
  });

  it('stays muted when a question comes and is answered', () => {
    const store = makeStore(true);
    start(store).mute(CH);
    store.dispatch({ type: 'question_add', question: question('q1') });
    store.dispatch({ type: 'question_remove', qid: 'q1' });
    expect(mutedChat(store.getState(), CH)).toBe(true);
  });

  it('refuses a conversation with no record (the room)', () => {
    expect(() => start(makeStore()).mute('room')).toThrow(/can't be muted/);
  });
});

describe('quiet everywhere', () => {
  it('a question in a muted chat goes to the bell already read, with no desktop notice', () => {
    const store = makeStore();
    const desktop: string[] = [];
    const notifier = new Notifier({ store, desktop: (n) => desktop.push(n.title) });
    start(store).mute(CH);
    store.dispatch({ type: 'question_add', question: question('q1') });
    vi.advanceTimersByTime(5_000);
    expect(store.getState().inbox).toHaveLength(1);
    expect(store.getState().inbox.filter((n) => !n.read)).toEqual([]);
    expect(desktop).toEqual([]);
    notifier.stop();
  });

  it('mutedNotice: only for a muted chat', () => {
    const store = makeStore();
    start(store).mute(CH);
    expect(mutedNotice(store.getState(), { channel: CH })).toBe(true);
    expect(mutedNotice(store.getState(), { channel: 'ws:w2' })).toBe(false);
    expect(mutedNotice(store.getState(), {})).toBe(false);
    // A plan's news names the plan; its home may have no record of its own.
    const st = { ...store.getState(), plans: { ...store.getState().plans, plans: [{ id: 'p9' }] }, triage: { 'plan:p9': { muted: { at: 1 } } } } as unknown as DomainState;
    expect(mutedNotice(st, { channel: 'room', plan: 'p9' })).toBe(true);
    expect(mutedNotice(st, { channel: 'room', plan: 'p8' })).toBe(false);
  });

  it('no corner pop-up and no phone push for a muted chat; the other chat still asks', () => {
    const store = makeStore();
    start(store).mute(CH);
    store.dispatch({ type: 'question_add', question: question('q1') });
    store.dispatch({ type: 'question_add', question: question('q2', 'ws:w2') });
    const st = store.getState();
    const seen = new Set<string>();
    expect(unseenNeeds(st, { quiet: false }, seen).map((n) => n.channel)).toEqual(['ws:w2']);
    const phone = freshNeeds(st, new Set());
    expect(phone.fresh.map((n) => n.topic)).toEqual(['conv:ws:w2']);
    // Still in the phone's Needs You, to answer there.
    expect(needsYou(st)).toHaveLength(2);
    // Unmute replays nothing: what was asked meanwhile is not news.
    services.at(-1)!.unmute(CH);
    const after = store.getState();
    expect(unseenNeeds(after, { quiet: false }, seen).map((n) => n.channel)).toEqual(['ws:w2']);
    expect(freshNeeds(after, phone.seen).fresh).toEqual([]);
  });
});

describe('a muted chat and its plan', () => {
  const plan = { id: 'p9', defaultProject: 'p1', home: CH, status: 'active', body: normalizeBody({ title: 'P', goal: 'g', milestones: [] }), draftRev: 1, autonomy: 'gated', maxParallel: 3, paused: false, testsAt: 'end', runs: {}, activity: [], createdAt: 0, updatedAt: 0 } as Plan;
  const begin = (store: Store): void => store.dispatch({ type: 'plan_put', plan });
  const end = (store: Store): void => store.dispatch({ type: 'plan_remove', id: plan.id });

  it('a muted chat stays muted when it becomes the home of a plan, and Unmute there ends it for good', () => {
    const store = makeStore();
    const service = start(store);
    service.mute(CH);
    begin(store);
    expect(mutedChat(store.getState(), CH)).toBe(true);
    expect(mutedChat(store.getState(), 'plan:p9')).toBe(true);
    service.unmute(CH);
    expect(mutedChat(store.getState(), CH)).toBe(false);
    end(store);
    expect(mutedChat(store.getState(), CH)).toBe(false);
  });

  it('Unmute after the plan is done clears the plan too: its tasks ring, and a reopened plan is not muted again', () => {
    const store = makeStore();
    begin(store);
    const service = start(store);
    service.mute(CH);
    store.dispatch({ type: 'plan_put', plan: { ...plan, status: 'done', shipped: { at: 1, how: 'pr', number: 1 } } as Plan });
    expect(mutedChat(store.getState(), CH)).toBe(true);
    service.unmute(CH);
    expect(mutedNotice(store.getState(), { channel: 'ws:w2', plan: 'p9' })).toBe(false);
    begin(store);
    expect(mutedChat(store.getState(), CH)).toBe(false);
  });

  it('a muted plan leaves its chat muted once the plan is over', () => {
    const store = makeStore();
    begin(store);
    const service = start(store);
    service.mute(CH);
    expect(mutedChat(store.getState(), 'plan:p9')).toBe(true);
    end(store);
    expect(mutedChat(store.getState(), CH)).toBe(true);
  });
});

describe('what still gets through, and what was already on its way', () => {
  it('a push held while you were at the computer is dropped once you mute the chat', () => {
    const store = makeStore();
    store.dispatch({ type: 'question_add', question: question('q1') });
    expect(pushNeeds(store.getState())).toHaveLength(1);
    start(store).mute(CH);
    expect(pushNeeds(store.getState())).toEqual([]);
  });

  it('a long run of yours that ends in the muted chat you look at makes no notice', () => {
    for (const muted of [false, true]) {
      const store = makeStore();
      const desktop: string[] = [];
      const notifier = new Notifier({ store, desktop: (n) => desktop.push(n.title) });
      if (muted) start(store).mute(CH);
      store.dispatch({ type: 'attention', attention: { ...store.getState().attention, front: true, visible: [CH] } });
      const run = (event: 'started' | 'done') => store.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event, text: 'hi', ts: Date.now(), channel: CH });
      run('started');
      vi.advanceTimersByTime(60_000);
      run('done');
      vi.advanceTimersByTime(5_000);
      expect(desktop).toHaveLength(muted ? 0 : 1);
      notifier.stop();
    }
  });

  it('a reminder you set yourself still rings in a muted chat', () => {
    const store = makeStore();
    start(store).mute(CH);
    expect(mutedNotice(store.getState(), { channel: CH, tag: 'woke' })).toBe(false);
  });
});

describe('the setting', () => {
  it('the card above the box is on by default', () => {
    expect(NotifySettings.parse({}).askCard).toBe(true);
  });
});
