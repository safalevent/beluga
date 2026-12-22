import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type NoticeEvent, Notifier } from '../src/core/notify.js';
import { type DomainState, Store, initialState } from '../src/core/store.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { TriageService } from '../src/core/triage/service.js';
import { type ChatTriage, applyTriage } from '../src/core/triage/model.js';
import { mutedChat } from '../src/core/triage/facts.js';
import { unseenNeeds } from '../packages/mac/src/gateway/popup-model.js';
import { freshNeeds, needsYou } from '../src/companion/needs-you.js';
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

