import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PhoneCalls } from '../src/companion/calls.js';
import { RefTable } from '../src/companion/files.js';
import { ConvSummary } from '../src/companion/protocol.js';
import { type ViewContext, convView, needsYou, workView } from '../src/companion/views.js';
import type { PendingQuestion } from '../src/core/collab-store.js';
import { Store, initialState } from '../src/core/store.js';
import { TriageService } from '../src/core/triage/service.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { calls } from '../packages/companion/lib/link/calls.js';
import { categorySections } from '../packages/companion/lib/triage.js';

/** The categories on the phone (BLG-74): what Work carries, the sheet's rows and what a call changes. */

const HOUR = 3_600_000;
const TOPIC = 'conv:ws:w1' as const;
const ws = (id: string): Workspace => ({ id, projectId: 'p1', projectRoot: '/tmp/app', name: id, path: `/tmp/app-${id}`, kind: 'worktree', createdAt: Date.now() - HOUR, external: false }) as Workspace;
const project = { id: 'p1', name: 'app', root: '/tmp/app', base: 'main', workspaces: [ws('w1'), ws('w2')] } as Project;
const ctx: ViewContext = { refs: new RefTable(() => 'ref00001'), mac: { name: 'Mac', version: '1' } };
const question: PendingQuestion = { qid: 'q1', requestId: 'q1', owner: 'me', channel: 'ws:w1', picked: {}, question: { kind: 'question', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } };

let dir: string;
let services: TriageService[];

function setup(on = true): { store: Store; service: TriageService } {
  const store = new Store({ ...initialState('room', 'ask', { chatCategories: on }), projects: [project], self: { peerId: 'me', name: 'rob' } as never, selfId: 'me' });
  const service = new TriageService({ store, file: path.join(dir, 'triage.json'), notify: () => undefined, history: () => [] });
  services.push(service);
  return { store, service };
}

const summaries = (store: Store) => workView(store.getState(), ctx).projects.flatMap((p) => p.conversations);
const summary = (store: Store, topic: string = TOPIC) => summaries(store).find((c) => c.topic === topic)!;

/** Make a phone's call on the service the way the host routes it. */
function phoneCalls(service: TriageService, call: { method: string; args: readonly unknown[] }): void {
  const [channel, until] = call.args as [string, number];
  if (call.method === 'triage.settle') service.settle(channel);
  else if (call.method === 'triage.unsettle') service.unsettle(channel);
  else if (call.method === 'triage.snooze') service.snooze(channel, until);
  else if (call.method === 'triage.wake') service.wake(channel);
  else throw new Error(`not a triage call: ${call.method}`);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'phone-triage-'));
  services = [];
});

afterEach(() => {
  for (const s of services) s.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('Work with chatCategories on', () => {
  it('a snoozed question leaves Needs You till its time, and the chat itself can still answer it (BLG-74)', () => {
    const { store, service } = setup();
    store.dispatch({ type: 'question_add', question } as never);
    service.snooze('ws:w1', Date.now() + HOUR);
    expect(summary(store)).toMatchObject({ category: 'snoozed' });
    expect(summary(store).needsYou).toBeFalsy();
    expect(needsYou(store.getState()).some((n) => n.topic === TOPIC)).toBe(false);
    expect(convView(store.getState(), ctx, TOPIC).needsYou.map((n) => n.topic)).toEqual([TOPIC]);
  });
});

describe('an older phone', () => {
  it('still reads a valid Work with the fields it does not know', () => {
    const { store, service } = setup();
    service.settle('ws:w1');
    const older = z.object({ projects: z.array(z.object({ conversations: z.array(ConvSummary.omit({ category: true, snoozedUntil: true, settledWhy: true, back: true })) })) });
    const read = older.parse(workView(store.getState(), ctx));
    expect(read.projects[0]?.conversations.map((c) => c.topic)).toContain(TOPIC);
    expect(read).not.toHaveProperty('categories');
  });
});

describe('the phone’s calls', () => {
  it('Settle calls triage.settle on the channel, and the chat moves to Settled for both screens', () => {
    const { store, service } = setup();
    const call = calls.settle(TOPIC);
    expect(call).toMatchObject({ method: 'triage.settle', args: ['ws:w1'] });
    expect(PhoneCalls['triage.settle'].args.safeParse(call.args).success).toBe(true);
    phoneCalls(service, call);
    // The Mac reads the same record; the phone's view and sections come from it.
    expect(store.getState().triage['ws:w1']?.settled?.why).toBe('you');
    expect(summary(store).category).toBe('settled');
    const sections = categorySections(workView(store.getState(), ctx).projects);
    expect(sections.settled.map((c) => c.topic)).toEqual([TOPIC]);
    expect(sections.active.flatMap((p) => p.conversations).map((c) => c.topic)).not.toContain(TOPIC);
  });
});
