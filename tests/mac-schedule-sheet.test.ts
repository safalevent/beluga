import { describe, expect, it } from 'vitest';
import { SentinelDraftSchema } from '../src/core/sentinel/schema.js';
import { type Moment, canSchedule, customMoment, customTime, isoLocal, momentAt, presetHint, presetTrigger, scheduleDraft, schedulePresets, timeIn } from '../packages/mac/src/chat/schedule-model.js';
import { spokenTime } from '../packages/mac/src/chat/schedule-words.js';

/** The /schedule sheet's model (BLG-400): an amount of time from now, the name, and the sentinel it makes. */

const NOW = new Date(2026, 10, 12, 14, 30, 15).getTime();
const REF = 'me-me-me-me-me-me-me-me-me-me-me0/ws:w1';

describe('timeIn', () => {
  it('is now + the amount, up to the next minute', () => {
    expect(timeIn(10, 'minutes', NOW)).toBe(new Date(2026, 10, 12, 14, 41).getTime());
    expect(timeIn(5, 'hours', NOW)).toBe(new Date(2026, 10, 12, 19, 31).getTime());
    expect(timeIn(0.5, 'hours', NOW)).toBe(new Date(2026, 10, 12, 15, 1).getTime());
  });

  it('days keep the clock time, also over a daylight-saving change', () => {
    // Every day of a year, so it crosses both changes wherever the test runs.
    const noon = new Date(2026, 0, 1, 12, 0);
    for (let n = 1; n <= 365; n++) {
      const d = new Date(timeIn(n, 'days', noon.getTime())!);
      expect([d.getHours(), d.getMinutes()]).toEqual([12, 0]);
    }
  });

  it('refuses nothing, less than nothing, a part of a day, and more than a year', () => {
    for (const n of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(timeIn(n, 'minutes', NOW)).toBeUndefined();
    expect(timeIn(1.5, 'days', NOW)).toBeUndefined();
    expect(timeIn(366, 'days', NOW)).toBeUndefined();
  });
});

describe('the Custom time', () => {
  const at = (t: Parameters<typeof customMoment>[0]): number | undefined => {
    const m = customMoment(t);
    return m && momentAt(m, NOW);
  };

  it('is no time when it is empty, zero or gone by', () => {
    const t = customTime(NOW);
    expect(at({ ...t, at: '' })).toBeUndefined();
    expect(at({ ...t, at: '2026-11-12T14:30' })).toBeUndefined();
    for (const amount of ['', '0', '-5', 'ten']) expect(at({ ...t, by: 'in', amount })).toBeUndefined();
  });
});

/** A time in plain words at the start of the message. NOW is Thu 12 Nov 2026, 14:30:15. */
describe('spokenTime', () => {
  const read = (text: string, now = NOW): { at: number; message: string } | undefined => {
    const t = spokenTime(text, now);
    return t && { at: momentAt(t.moment, now)!, message: t.message };
  };
  const day = (d: number, h: number, m = 0): number => new Date(2026, 10, d, h, m).getTime();

  it.each<[string, number, string]>([
    ['in 10 minutes check the build', day(12, 14, 41), 'check the build'],
    ['in 3 days at 9 check', day(15, 9), 'check'],
    ['tomorrow check', day(13, 9), 'check'],
    ['next friday check', day(20, 9), 'check'],
    ['3pm tomorrow check', day(13, 15), 'check'],
    ['at 5 check', day(12, 17), 'check'],
    // A number after the day is the message's.
    ['tomorrow 10 files need review', day(13, 9), '10 files need review'],
  ])('%j', (text, at, message) => {
    expect(read(text)).toEqual({ at, message });
  });

  it.each([
    'check the build',
    'check the build in 10 minutes',
    '10 files need review',
    // Two times.
    'tomorrow and friday check',
    // Read in part, it would be twelve hours off.
    'tomorrow at 8 in the evening check',
    // Gone by.
    'yesterday check',
    // Again and again: not a one-time moment.
    'every monday at 9 check',
    'at 9 check the build every day',
  ])('leaves %j whole', (text) => {
    expect(spokenTime(text, NOW)).toBeUndefined();
  });

  it('an amount of time counts from when you press; a moment stays', () => {
    expect(spokenTime('in 90 minutes check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 90, unit: 'minutes' });
    expect(spokenTime('in 2 hours check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 2, unit: 'hours' });
    expect(spokenTime('in a week check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 7, unit: 'days' });
    expect(spokenTime('tomorrow check', NOW)?.moment).toEqual<Moment>({ by: 'at', at: day(13, 9) });
  });
});

describe('isoLocal', () => {
  it('writes a local moment with its offset, which parses back to the same time', () => {
    const at = new Date(2026, 0, 3, 7, 5).getTime();
    expect(new Date(isoLocal(at)).getTime()).toBe(at);
    expect(isoLocal(at)).toMatch(/^2026-01-03T07:05:00[+-]\d\d:\d\d$/);
  });
});

describe('scheduleDraft', () => {
  it('makes a sentinel with that trigger and one chat step to this chat, in its project', () => {
    const trigger = { kind: 'schedule' as const, every: 'day' as const, at: '09:00', missed: 'skip' as const };
    const draft = scheduleDraft({ trigger, prompt: 'Send XYZ', ref: REF, projectId: 'api' });
    expect(draft).toEqual({ name: 'Send XYZ', icon: 'calendar', projectId: 'api', trigger, steps: [{ kind: 'chat', name: 'Wake this chat', to: REF, text: 'Send XYZ' }] });
    expect(SentinelDraftSchema.safeParse(draft).success).toBe(true);
  });
});

describe('/schedule', () => {
  it('not in a chat Beluga made for itself (a sentinel run’s Your Mac chat)', () => {
    const chats = [
      { id: 'abc1', auto: true as const },
      { id: 'mine1' },
    ];
    expect(canSchedule('mac:assistant:abc1', false, chats)).toBe(false);
    expect(canSchedule('mac:assistant:mine1', false, chats)).toBe(true);
    expect(canSchedule('mac:assistant', false, chats)).toBe(true);
  });
});

/** The message box's Schedule mode (BLG-1023): its When presets, worked out from now (Thu 12 Nov, 14:30). */
describe('schedule presets', () => {
  it('each preset makes a sentinel the daemon takes', () => {
    for (const p of schedulePresets(NOW)) {
      expect(SentinelDraftSchema.safeParse(scheduleDraft({ trigger: presetTrigger(p, NOW), prompt: 'Send XYZ', ref: REF })).success).toBe(true);
      expect(presetHint(p, NOW)).toMatch(/\d:\d\d$/);
    }
  });
});
