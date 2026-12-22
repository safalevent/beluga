import { describe, expect, it } from 'vitest';
import { type ChatTriage, type TriageEvent, type TriageFacts, SETTLE_WORKING_MESSAGE, applyTriage, categoryOf, handRaisedOf, settleRefusal } from '../src/core/triage/model.js';
import { initialState, reduceDomain } from '../src/core/store.js';

const AT = 1_000;
const idle: TriageFacts = { handRaised: false, working: false };
const busy: TriageFacts = { handRaised: false, working: true };
const hand: TriageFacts = { handRaised: true, working: false };

const snoozed: ChatTriage = { snoozed: { at: 500, until: 5_000, seen: [] } };
const settled: ChatTriage = { settled: { at: 500, why: 'you' } };
const snooze: TriageEvent = { kind: 'snooze', at: AT, until: AT + 60_000, seen: [] };

const after = (record: ChatTriage | undefined, event: TriageEvent, facts: TriageFacts = idle) => categoryOf(applyTriage(record, event), facts);

describe('categoryOf', () => {
  it('a snooze wins over a raised hand (BLG-74)', () => {
    expect(categoryOf(snoozed, { handRaised: true, working: true })).toBe('snoozed');
    expect(categoryOf({ ...snoozed, ...settled }, hand)).toBe('snoozed');
  });
  it('a raised hand wins over a settle and over work', () => {
    expect(categoryOf(settled, { handRaised: true, working: true })).toBe('active');
  });
  it('a snooze wins over a settle and over work', () => {
    expect(categoryOf({ ...snoozed, ...settled }, busy)).toBe('snoozed');
  });
  it('a settle wins over work', () => {
    expect(categoryOf(settled, busy)).toBe('settled');
  });
  it('a running turn with no record is working', () => {
    expect(categoryOf(undefined, busy)).toBe('working');
  });
  it('otherwise active', () => {
    expect(categoryOf(undefined, idle)).toBe('active');
    expect(categoryOf({ lastAt: 1 }, idle)).toBe('active');
  });
});

describe('the transition table', () => {
  it('Working, a hand is raised: Active', () => {
    expect(after(undefined, { kind: 'hand_raised', at: AT }, { handRaised: true, working: true })).toBe('active');
  });

  it('Working, you snooze: Snoozed, and the agent keeps working', () => {
    expect(after(undefined, snooze, busy)).toBe('snoozed');
  });

  it('Active, you settle: Settled', () => {
    expect(settleRefusal(undefined, idle, 'you')).toBeUndefined();
    expect(applyTriage(undefined, { kind: 'settle', at: AT, why: 'you' }).settled).toEqual({ at: AT, why: 'you' });
    expect(after(undefined, { kind: 'settle', at: AT, why: 'you' })).toBe('settled');
  });

  it('Active, PR merges: Settled with its number', () => {
    const next = applyTriage(undefined, { kind: 'settle', at: AT, why: 'pr_merged', pr: 7 });
    expect(next.settled).toEqual({ at: AT, why: 'pr_merged', pr: 7 });
    expect(next.settledPr).toBe(7);
    expect(categoryOf(next, idle)).toBe('settled');
  });

  it('Working, you settle: not allowed', () => {
    expect(settleRefusal(undefined, busy, 'you')).toBe(SETTLE_WORKING_MESSAGE);
  });

  it('Working, PR merges: waits, then Settled when the turn ends', () => {
    expect(settleRefusal(undefined, busy, 'pr_merged')).toBe(SETTLE_WORKING_MESSAGE);
    expect(settleRefusal(undefined, idle, 'pr_merged')).toBeUndefined();
  });

  it('Snoozed, time passes: Active with backAt', () => {
    const next = applyTriage(snoozed, { kind: 'wake', at: AT });
    expect(next.snoozed).toBeUndefined();
    expect(next.backAt).toBe(AT);
    expect(categoryOf(next, idle)).toBe('active');
  });

  it('Snoozed, hand raised: stays Snoozed till its time (BLG-74)', () => {
    const next = applyTriage(snoozed, { kind: 'hand_raised', at: AT });
    expect(next.snoozed).toEqual(snoozed.snoozed);
    expect(next.backAt).toBeUndefined();
    expect(categoryOf(next, hand)).toBe('snoozed');
  });

  it('Snoozed, your message: Active or Working, no backAt', () => {
    const next = applyTriage(snoozed, { kind: 'own_message', at: AT });
    expect(next.snoozed).toBeUndefined();
    expect(next.backAt).toBeUndefined();
    expect(categoryOf(next, idle)).toBe('active');
    expect(categoryOf(next, busy)).toBe('working');
  });

  it('Snoozed, @mention of you: Active with backAt', () => {
    const next = applyTriage(snoozed, { kind: 'mention', at: AT });
    expect(next.snoozed).toBeUndefined();
    expect(next.backAt).toBe(AT);
    expect(categoryOf(next, idle)).toBe('active');
  });

  it.each<[string, TriageEvent]>([
    ['agent text', { kind: 'agent_text', at: AT }],
    ['turn ends', { kind: 'turn_end', at: AT }],
    ['a person writes without a mention', { kind: 'person_message', at: AT }],
  ])('Snoozed, %s: stays Snoozed', (_what, event) => {
    expect(after(snoozed, event)).toBe('snoozed');
    expect(applyTriage(snoozed, event).backAt).toBeUndefined();
  });

  it('Snoozed, you settle: Settled, also while a turn runs', () => {
    expect(settleRefusal(snoozed, busy, 'you')).toBeUndefined();
    const next = applyTriage({ ...snoozed, backAt: 1 }, { kind: 'settle', at: AT, why: 'you' });
    expect(next.snoozed).toBeUndefined();
    expect(next.backAt).toBeUndefined();
    expect(categoryOf(next, busy)).toBe('settled');
  });

  it('Snoozed, PR merges: Settled', () => {
    const next = applyTriage(snoozed, { kind: 'settle', at: AT, why: 'pr_merged', pr: 7 });
    expect(next.snoozed).toBeUndefined();
    expect(categoryOf(next, idle)).toBe('settled');
  });

  it('Settled, you un-settle: Active, holdIdle set', () => {
    const next = applyTriage({ ...settled, settledPr: 7 }, { kind: 'unsettle' });
    expect(next.settled).toBeUndefined();
    expect(next.holdIdle).toBe(true);
    expect(next.settledPr).toBe(7);
    expect(categoryOf(next, idle)).toBe('active');
  });

  it('Settled, your message: Working', () => {
    expect(after(settled, { kind: 'own_message', at: AT }, busy)).toBe('working');
  });

  it('Settled, any turn starts: Working', () => {
    expect(after(settled, { kind: 'turn_start', at: AT }, busy)).toBe('working');
  });

  it('Settled, another person writes: Active', () => {
    expect(after(settled, { kind: 'person_message', at: AT })).toBe('active');
  });

  it('Settled, hand raised: Active, and the settle does not come back', () => {
    const next = applyTriage(settled, { kind: 'hand_raised', at: AT });
    expect(next.settled).toBeUndefined();
    expect(next.backAt).toBeUndefined();
    expect(categoryOf(next, idle)).toBe('active');
  });

  it('Settled, system notice: stays Settled, no activity', () => {
    expect(applyTriage(settled, { kind: 'system' })).toBe(settled);
  });

  it('Settled, you snooze: Snoozed', () => {
    const next = applyTriage(settled, snooze);
    expect(next.settled).toBeUndefined();
    expect(categoryOf(next, idle)).toBe('snoozed');
  });
});

describe('activity', () => {
  it.each<TriageEvent>([
    { kind: 'own_message', at: AT },
    { kind: 'answer', at: AT },
    { kind: 'mention', at: AT },
    { kind: 'person_message', at: AT },
    { kind: 'hand_raised', at: AT },
    { kind: 'turn_start', at: AT },
    { kind: 'turn_end', at: AT },
    { kind: 'agent_text', at: AT },
  ])('$kind stores lastAt and clears holdIdle', (event) => {
    const next = applyTriage({ holdIdle: true, lastAt: 1 }, event);
    expect(next.lastAt).toBe(AT);
    expect(next.holdIdle).toBeUndefined();
  });

  it('wake and un-settle on a chat in another state change nothing', () => {
    const record: ChatTriage = { lastAt: 1 };
    expect(applyTriage(record, { kind: 'wake', at: AT })).toBe(record);
    expect(applyTriage(record, { kind: 'unsettle' })).toBe(record);
  });

  it('keeps autoSettle through every change', () => {
    const record: ChatTriage = { autoSettle: false };
    expect(applyTriage(record, snooze).autoSettle).toBe(false);
    expect(applyTriage(record, { kind: 'settle', at: AT, why: 'you' }).autoSettle).toBe(false);
  });
});

describe('handRaisedOf', () => {
  const open = (...openIds: string[]) => ({ openIds, planStuck: false });

  it('any open approval or question raises a hand without a snooze', () => {
    expect(handRaisedOf(undefined, open('q1'))).toBe(true);
    expect(handRaisedOf(settled, open('q1'))).toBe(true);
    expect(handRaisedOf(undefined, open())).toBe(false);
  });

  it('a question open at snooze time raises no hand; a new one does', () => {
    const record: ChatTriage = { snoozed: { at: 500, until: 5_000, seen: ['q1'] } };
    expect(handRaisedOf(record, open('q1'))).toBe(false);
    expect(categoryOf(record, { handRaised: handRaisedOf(record, open('q1')), working: false })).toBe('snoozed');
    expect(handRaisedOf(record, open('q1', 'q2'))).toBe(true);
    // Later wins: the new question waits for the reminder (BLG-74).
    expect(categoryOf(record, { handRaised: handRaisedOf(record, open('q1', 'q2')), working: false })).toBe('snoozed');
  });

  it('a failed run older than the snooze does not end it; a newer one does', () => {
    expect(handRaisedOf(snoozed, { ...open(), failedAt: 400 })).toBe(false);
    expect(handRaisedOf(snoozed, { ...open(), failedAt: 500 })).toBe(false);
    expect(handRaisedOf(snoozed, { ...open(), failedAt: 600 })).toBe(true);
  });

  it('a failed run raises no hand without a snooze', () => {
    expect(handRaisedOf(undefined, { ...open(), failedAt: 600 })).toBe(false);
    expect(handRaisedOf(settled, { ...open(), failedAt: 600 })).toBe(false);
  });

  it('a stuck plan raises a hand, also through a snooze, but stays in Later', () => {
    expect(handRaisedOf(snoozed, { openIds: [], planStuck: true })).toBe(true);
    expect(categoryOf(snoozed, hand)).toBe('snoozed');
  });
});

describe('a snapshot from a daemon before triage', () => {
  it('still takes an attention change', () => {
    const { triage: _none, ...older } = initialState('room', 'ask');
    const next = reduceDomain(older as ReturnType<typeof initialState>, { type: 'attention', attention: { ...older.attention, shown: ['ws:w1'] } });
    expect(next.attention.shown).toEqual(['ws:w1']);
  });
});
