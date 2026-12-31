import { describe, expect, it } from 'vitest';
import { botChannel } from '../src/core/sentinel/bot.js';
import type { Notice } from '../src/core/work-store.js';
import { atComputer, usedSince } from '../packages/mac/src/lib/presence.js';
import { COME_AT_ONCE, clearedSince, dealtWith, nextVisit, noticesOf, tooMany } from '../packages/mac/src/sentinel/bot/visits.js';

/** Which whale comes by when you are back, and which one you dealt with already (docs/sentinel-bots.md, One comes by). */

const HOUR = 3_600_000;
const NOW = 1_700_000_000_000;
const OPENED = NOW - 24 * HOUR;
const NONE = new Set<string>();
type State = Parameters<typeof nextVisit>[0];

const whale = (id: string) => ({ id, name: id, icon: 'calendar', trigger: { kind: 'manual' }, steps: [], access: 'look', limits: { minutes: 30, pauseAfter: 3 }, notify: 'mac', paused: false, failures: 0, createdAt: 0, updatedAt: 0 });
const said = (id: string, hoursAgo: number, runId = `r-${id}`) => ({ id: `m-${id}`, type: 'chat', from: 'me', text: 'Renew your licence', ts: NOW - hoursAgo * HOUR, byAgent: true, channel: botChannel(id), bot: { kind: 'run', runId } });
const notice = (key: string, read = false, id = 1): Notice => ({ id, kind: 'done', tag: 'sentinel', title: 'x', body: '', key, ts: NOW, read });
const state = (over: { log?: unknown[]; inbox?: readonly Notice[]; ids?: string[]; chats?: unknown[] }): State =>
  ({ log: over.log ?? [], inbox: over.inbox ?? [], view: { kind: 'home' }, sentinel: { items: (over.ids ?? ['a']).map(whale), runs: [], chats: { chats: over.chats ?? [] } } }) as unknown as State;

describe('a whale that waited for you', () => {
  it('comes when you are back hours later, unless its notification was read or cleared meanwhile', () => {
    const log = [said('a', 4)];
    const unread = state({ log, inbox: [notice('r-a')] });
    expect(nextVisit(unread, NONE, OPENED, NOW)?.key).toBe('m-a');
    expect(nextVisit(state({ log, inbox: [notice('r-a', true)] }), NONE, OPENED, NOW)).toBeUndefined();
    expect(clearedSince(unread.inbox, state({ log }), NOW)).toEqual(['m-a']);
    // It never had a notification: nothing was cleared, and it comes.
    expect(clearedSince([], state({ log }), NOW)).toEqual([]);
    expect(nextVisit(state({ log }), NONE, OPENED, NOW)?.key).toBe('m-a');
  });

  it('from before the window opened, comes only while the bell has it unread', () => {
    const log = [said('a', 4)];
    expect(nextVisit(state({ log }), NONE, NOW, NOW)).toBeUndefined();
    expect(nextVisit(state({ log, inbox: [notice('r-a:failed')] }), NONE, NOW, NOW)?.key).toBe('m-a');
  });

  it('a question you read about doesn’t come, one you didn’t does', () => {
    const chats = [{ sentinelId: 'a', ask: { id: 'q1', text: 'Shall I?', choices: ['Yes', 'No'], at: NOW, runId: 'r-a' } }];
    expect(nextVisit(state({ chats, inbox: [notice('q1', true)] }), NONE, OPENED, NOW)).toBeUndefined();
    // Without one of its own, its run's says it: read or cleared, the question doesn't come.
    expect(nextVisit(state({ chats, inbox: [notice('r-a', true)] }), NONE, OPENED, NOW)).toBeUndefined();
    expect(clearedSince([notice('r-a')], state({ chats }), NOW)).toEqual(['q1']);
    expect(clearedSince([notice('q1'), notice('r-a', false, 2)], state({ chats, inbox: [notice('r-a', false, 2)] }), NOW)).toEqual(['q1']);
    // With its own, its run's says nothing about it.
    expect(nextVisit(state({ chats, inbox: [notice('q1'), notice('r-a', true, 2)] }), NONE, OPENED, NOW)?.askId).toBe('q1');
  });

  it('only the newest few come at once', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const st = state({ ids, log: ids.map((id, i) => said(id, 5 - i)) });
    expect(nextVisit(st, NONE, OPENED, NOW)?.key).toBe('m-e');
    expect(tooMany(st, NONE, OPENED, NOW)).toEqual(['m-b', 'm-a']);
    expect(ids.length - 2).toBe(COME_AT_ONCE);
  });

  it('its own notifications are the ones a click reads, not another run’s', () => {
    const inbox = [notice('r1', false, 1), notice('r1:paused', false, 2), notice('r10', false, 3), notice('t1', false, 4)];
    expect(noticesOf({ runId: 'r1' }, inbox).map((n) => n.id)).toEqual([1, 2]);
    expect(noticesOf({ runId: 'r1', thoughtId: 't1' }, inbox).map((n) => n.id)).toEqual([4]);
    expect(noticesOf({}, inbox)).toEqual([]);
    // A question about a run without a notification of its own reads the run's.
    expect(dealtWith({ askId: 'q1', runId: 'r1' }, inbox).map((n) => n.id)).toEqual([1, 2]);
  });
});

describe('at the computer', () => {
  it('is a recent touch with the screen unlocked; a whale’s time starts at a touch after it came', () => {
    expect(atComputer({ usedAt: NOW - 5_000, locked: false }, NOW)).toBe(true);
    expect(atComputer({ usedAt: NOW - 10 * 60_000, locked: false }, NOW)).toBe(false);
    expect(atComputer({ usedAt: NOW, locked: true }, NOW)).toBe(false);
    expect(usedSince({ usedAt: NOW - 1, locked: false }, NOW)).toBe(false);
    expect(usedSince({ usedAt: NOW + 1, locked: false }, NOW)).toBe(true);
  });
});
