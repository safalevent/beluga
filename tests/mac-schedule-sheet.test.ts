import { describe, expect, it } from 'vitest';
import { SentinelDraftSchema } from '../src/core/sentinel/schema.js';
import type { ChatSchedule } from '../src/core/sentinel/model.js';
import { type Moment, canSchedule, customMoment, customTime, isoLocal, momentAt, nextWholeHour, once, presetHint, presetLabel, presetRepeats, presetTrigger, scheduleCommand, scheduleDraft, scheduleMark, scheduleName, schedulePresets, scheduleSpent, timeIn, whenWords } from '../packages/mac/src/chat/schedule-model.js';
import { type MentionPiece, markTime } from '../packages/mac/src/chat/mentions.js';
import { mayStartWithTime, spokenTime } from '../packages/mac/src/chat/schedule-words.js';

/** The /schedule sheet's model (BLG-400): an amount of time from now, the name, and the sentinel it makes. */

const NOW = new Date(2026, 10, 12, 14, 30, 15).getTime();
const REF = 'me-me-me-me-me-me-me-me-me-me-me0/ws:w1';

describe('timeIn', () => {
  it('is now + the amount, up to the next minute', () => {
    expect(timeIn(10, 'minutes', NOW)).toBe(new Date(2026, 10, 12, 14, 41).getTime());
    expect(timeIn(5, 'hours', NOW)).toBe(new Date(2026, 10, 12, 19, 31).getTime());
    expect(timeIn(0.5, 'hours', NOW)).toBe(new Date(2026, 10, 12, 15, 1).getTime());
  });

  it('a tiny amount is still at least a minute ahead, never in the past', () => {
    expect(timeIn(0.001, 'hours', NOW)).toBe(new Date(2026, 10, 12, 14, 32).getTime());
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

  it('starts an hour from now, both ways', () => {
    const t = customTime(NOW);
    expect(at(t)).toBe(new Date(2026, 10, 12, 15, 31).getTime());
    expect(at({ ...t, by: 'in' })).toBe(at(t));
  });

  it('starts at a time given to it: a moment, or an amount that still counts from when you press', () => {
    const friday = new Date(2026, 10, 13, 9, 0).getTime();
    expect(customTime(NOW, { by: 'at', at: friday })).toMatchObject({ by: 'at' });
    expect(at(customTime(NOW, { by: 'at', at: friday }))).toBe(friday);
    const ten = customTime(NOW, { by: 'in', amount: 10, unit: 'minutes' });
    expect(ten).toMatchObject({ by: 'in', amount: '10', unit: 'minutes' });
    expect(momentAt(customMoment(ten)!, NOW + 3_600_000)).toBe(new Date(2026, 10, 12, 15, 41).getTime());
  });

  it('is no time when it is empty, zero or gone by', () => {
    const t = customTime(NOW);
    expect(at({ ...t, at: '' })).toBeUndefined();
    expect(at({ ...t, at: '2026-11-12T14:30' })).toBeUndefined();
    for (const amount of ['', '0', '-5', 'ten']) expect(at({ ...t, by: 'in', amount })).toBeUndefined();
  });
});

describe('a new Once on the sentinel page', () => {
  it('starts at the next whole local hour', () => {
    expect(nextWholeHour(NOW)).toBe(new Date(2026, 10, 12, 15, 0).getTime());
    expect(nextWholeHour(new Date(2026, 10, 12, 14, 0).getTime())).toBe(new Date(2026, 10, 12, 15, 0).getTime());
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
    ['In 10 min: check the build', day(12, 14, 41), 'check the build'],
    ['in 2h check', day(12, 16, 31), 'check'],
    ['in an hour, check', day(12, 15, 31), 'check'],
    ['in half an hour check', day(12, 15, 1), 'check'],
    ['in 2 hours and 30 minutes check', day(12, 17, 1), 'check'],
    ['an hour from now check', day(12, 15, 31), 'check'],
    ['in 3 days check', day(15, 14, 31), 'check'],
    ['in 3 days at 9 check', day(15, 9), 'check'],
    ['in 10 hours 5 files need review', day(13, 0, 31), '5 files need review'],
    // A day alone is at 9:00.
    ['tomorrow check', day(13, 9), 'check'],
    ['tomorrow to check the build', day(13, 9), 'check the build'],
    ['tomorrow\ncheck', day(13, 9), 'check'],
    ['next friday check', day(20, 9), 'check'],
    ['on monday: check', day(16, 9), 'check'],
    ['friday, check', day(13, 9), 'check'],
    ['2026-12-24 check', new Date(2026, 11, 24, 9).getTime(), 'check'],
    ['on 24 december check', new Date(2026, 11, 24, 9).getTime(), 'check'],
    // A part of the day, as the presets have it.
    ['tomorrow morning check', day(13, 9), 'check'],
    ['this evening check', day(12, 18), 'check'],
    // A clock time.
    ['tomorrow at 9:30, check', day(13, 9, 30), 'check'],
    ['at 17:00 check', day(12, 17), 'check'],
    ['9am check', day(13, 9), 'check'],
    ['3pm tomorrow check', day(13, 15), 'check'],
    ['at noon check', day(13, 12), 'check'],
    ['friday 15:00 check', day(13, 15), 'check'],
    // Without am or pm: the next one ahead today; on another day, an hour people are awake at.
    ['at 5 check', day(12, 17), 'check'],
    ['today at 9 check', day(12, 21), 'check'],
    ['tomorrow at 5 check', day(13, 17), 'check'],
    ['tomorrow at 05:00 check', day(13, 5), 'check'],
    ['tomorrow morning at 5 check', day(13, 5), 'check'],
    ['thursday at 5 check', day(12, 17), 'check'],
    // A number after the day is the message's.
    ['tomorrow 10 files need review', day(13, 9), '10 files need review'],
    // What the message says repeats, not the schedule.
    ['in 10 minutes check the job that runs every hour', day(12, 14, 41), 'check the job that runs every hour'],
    // Only a time, with nothing to send yet.
    ['in 10 minutes', day(12, 14, 41), ''],
    ['in 10 minutes to', day(12, 14, 41), ''],
  ])('%j', (text, at, message) => {
    expect(read(text)).toEqual({ at, message });
  });

  it.each([
    'check the build',
    'remind me of the meeting tomorrow',
    'check the build in 10 minutes',
    // Not a time, or a weak one.
    'Tomorrow’s standup notes',
    "Tomorrow's standup notes",
    'Tomorrow is a holiday',
    'May I ask you something',
    'May 5 people join?',
    'March on with the plan',
    'Sun is out',
    'Sunday lunch menu',
    'Friday deploy checklist',
    '10 files need review',
    '10 minutes of silence',
    'Now check the build',
    'Today we ship',
    'Midnight theme is broken',
    'Morning all',
    '3/4 of the tests pass',
    'in 1',
    'in december we ship',
    'in a second commit, fix the test',
    'in 10 minutes or less, sum it up',
    'in 0 minutes check',
    'in 99999 days check',
    // Two times.
    'tomorrow and friday check',
    'monday to friday check',
    'tomorrow at 9 - 10 check',
    // Read in part, it would be twelve hours off.
    'tomorrow at 8 in the evening check',
    // Gone by.
    'yesterday check',
    'last friday check',
    '5 minutes ago it broke',
    'this morning check',
    'today at 9am check',
    '2020-01-01 check',
    // Again and again: not a one-time moment.
    'every monday at 9 check',
    'every day check',
    'mondays check',
    'on mondays at 9 check',
    'at 9 every day check',
    'at 9am on weekdays check',
    'at 9 daily check',
    'at 9 check the build every day',
    'on monday at 9 check the build every week',
  ])('leaves %j whole', (text) => {
    expect(spokenTime(text, NOW)).toBeUndefined();
  });

  it('keeps the rest of the message as it is', () => {
    expect(spokenTime('in 10 minutes\n\nCheck:\n- tomorrow\n- at 5', NOW)?.message).toBe('Check:\n- tomorrow\n- at 5');
  });

  it('says where its words are in the box, after any spaces and new lines, and they are marked there', () => {
    for (const [text, phrase] of [['in 10 minutes check', 'in 10 minutes'], [' \n\t In 10 minutes:\ncheck in 10 minutes', 'In 10 minutes'], ['  tomorrow', 'tomorrow'], ['friday, check', 'friday']] as const) {
      const { span } = spokenTime(text, NOW)!;
      expect(text.slice(span.start, span.end)).toBe(phrase);
      const pieces = markTime([{ text }], span);
      expect(pieces.map((p) => ('ref' in p ? p.raw : p.text)).join('')).toBe(text);
      expect(pieces.flatMap((p) => ('ref' in p ? [p.raw] : []))).toEqual([phrase]);
    }
  });

  it('marks the time beside the mentions after it', () => {
    const text = 'at 5 ask @mia about it';
    const mia: MentionPiece = { raw: '@mia', ref: { kind: 'friend', label: 'mia' } };
    expect(markTime([{ text: 'at 5 ask ' }, mia, { text: ' about it' }], spokenTime(text, NOW)!.span)).toEqual([
      { raw: 'at 5', ref: { kind: 'time', label: 'at 5' } },
      { text: ' ask ' },
      mia,
      { text: ' about it' },
    ]);
  });

  it('an amount of time counts from when you press; a moment stays', () => {
    expect(spokenTime('in 90 minutes check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 90, unit: 'minutes' });
    expect(spokenTime('in 2 hours check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 2, unit: 'hours' });
    expect(spokenTime('in a week check', NOW)?.moment).toEqual<Moment>({ by: 'in', amount: 7, unit: 'days' });
    expect(spokenTime('tomorrow check', NOW)?.moment).toEqual<Moment>({ by: 'at', at: day(13, 9) });
  });
});

describe('mayStartWithTime', () => {
  it('lets through every start a time can have, and skips the rest before chrono reads it', () => {
    for (const text of ['in 10 minutes check', 'at 5 ask', 'tomorrow at 9', 'tmrw', 'tonight', 'next friday', 'friday, ship it', '10:30 standup', 'dec 24 wrap up', '  on monday', 'the day after tomorrow', '2027-01-14 go']) expect(mayStartWithTime(text), text).toBe(true);
    for (const text of ['Check the build', 'fix the login bug', 'why is this slow?', '']) expect(mayStartWithTime(text), text).toBe(false);
  });
  it('never hides a time spokenTime finds', () => {
    for (const text of ['in 10 minutes check the build', 'tomorrow at 9:30, review', 'next friday send the notes', 'at 5 ask mia']) {
      expect(spokenTime(text, NOW), text).toBeDefined();
      expect(mayStartWithTime(text), text).toBe(true);
    }
  });
});

describe('isoLocal', () => {
  it('writes a local moment with its offset, which parses back to the same time', () => {
    const at = new Date(2026, 0, 3, 7, 5).getTime();
    expect(new Date(isoLocal(at)).getTime()).toBe(at);
    expect(isoLocal(at)).toMatch(/^2026-01-03T07:05:00[+-]\d\d:\d\d$/);
  });
});

describe('scheduleName', () => {
  it('is the prompt’s first line, cut short', () => {
    expect(scheduleName('Send the status\nand more')).toBe('Send the status');
    expect(scheduleName('x'.repeat(80))).toBe(`${'x'.repeat(47)}…`);
    expect(scheduleName('   ')).toBe('Chat schedule');
  });
});

describe('scheduleDraft', () => {
  it('makes a sentinel with that trigger and one chat step to this chat, in its project', () => {
    const trigger = { kind: 'schedule' as const, every: 'day' as const, at: '09:00', missed: 'skip' as const };
    const draft = scheduleDraft({ trigger, prompt: 'Send XYZ', ref: REF, projectId: 'api' });
    expect(draft).toEqual({ name: 'Send XYZ', icon: 'calendar', projectId: 'api', trigger, steps: [{ kind: 'chat', name: 'Wake this chat', to: REF, text: 'Send XYZ' }] });
    expect(SentinelDraftSchema.safeParse(draft).success).toBe(true);
  });

  it('a Your Mac chat has no project', () => {
    const draft = scheduleDraft({ trigger: once(timeIn(1, 'hours', NOW)!), prompt: 'Hi', ref: REF });
    expect(draft).not.toHaveProperty('projectId');
    expect(SentinelDraftSchema.safeParse(draft).success).toBe(true);
  });
});

describe('/schedule', () => {
  it('takes the prompt after the command', () => {
    expect(scheduleCommand('/schedule')).toBe('');
    expect(scheduleCommand('/schedule  Send XYZ\nplease ')).toBe('Send XYZ\nplease');
    expect(scheduleCommand('/schedules')).toBeUndefined();
    expect(scheduleCommand('schedule this')).toBeUndefined();
  });

  it('works in your worktree, project and Your Mac chats only', () => {
    expect(canSchedule('ws:w1', false)).toBe(true);
    expect(canSchedule('mac:assistant', false)).toBe(true);
    expect(canSchedule('mac:assistant:abc1', false)).toBe(true);
    expect(canSchedule('ws:w1', true)).toBe(false);
    expect(canSchedule('room', false)).toBe(false);
    expect(canSchedule('dm:bob', false)).toBe(false);
  });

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

describe('a one-time schedule that already ran', () => {
  const row = (over: Partial<ChatSchedule>): ChatSchedule => ({ id: 's', name: 'S', icon: 'calendar', trigger: { kind: 'once', at: isoLocal(NOW), missed: 'catch-up' }, paused: false, prompt: 'Hi', running: false, ...over });
  const daily = { kind: 'schedule' as const, every: 'day' as const, at: '09:00', missed: 'skip' as const };

  it('is spent: a once trigger, on, with no next time and no run going', () => {
    expect(scheduleSpent(row({}))).toBe(true);
    expect(scheduleSpent(row({ nextAt: NOW + 1 }))).toBe(false);
    expect(scheduleSpent(row({ running: true }))).toBe(false);
    expect(scheduleSpent(row({ paused: true }))).toBe(false);
    expect(scheduleSpent(row({ trigger: daily }))).toBe(false);
  });

  it('the sidebar’s clock reads it as off', () => {
    expect(scheduleMark([])).toBeUndefined();
    expect(scheduleMark([row({})])).toEqual({ count: 1, paused: true });
    expect(scheduleMark([row({}), row({ id: 't', trigger: daily, nextAt: NOW + 1 })])).toEqual({ count: 2, paused: false });
    expect(scheduleMark([row({}), row({ id: 't', paused: true })])).toEqual({ count: 2, paused: true });
  });
});

/** The message box's Schedule mode (BLG-1023): its When presets, worked out from now (Thu 12 Nov, 14:30). */
describe('schedule presets', () => {
  const at = (t: { kind: string; at: string }) => new Date(t.at).getTime();

  it('offers This evening only before 5 PM', () => {
    expect(schedulePresets(NOW)).toContain('evening');
    expect(schedulePresets(new Date(2026, 10, 12, 17, 5).getTime())).not.toContain('evening');
  });

  it('once: in an hour, this evening at 18:00, tomorrow at 9:00, each a moment that runs if the Mac slept', () => {
    expect(at(presetTrigger('in-1h', NOW))).toBe(new Date(2026, 10, 12, 15, 31).getTime());
    expect(at(presetTrigger('evening', NOW))).toBe(new Date(2026, 10, 12, 18, 0).getTime());
    expect(presetTrigger('tomorrow', NOW)).toMatchObject({ kind: 'once', missed: 'catch-up' });
    expect(at(presetTrigger('tomorrow', NOW))).toBe(new Date(2026, 10, 13, 9, 0).getTime());
  });

  it('repeating: every morning, every weekday, every week on today', () => {
    expect(presetTrigger('daily', NOW)).toEqual({ kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' });
    expect(presetTrigger('weekdays', NOW)).toMatchObject({ every: 'week', days: [1, 2, 3, 4, 5] });
    expect(presetTrigger('weekly', NOW)).toMatchObject({ every: 'week', days: [4] });
    expect(presetLabel('weekly', NOW)).toBe('Every Thursday');
    expect(['in-1h', 'tomorrow', 'daily', 'weekly'].map((p) => presetRepeats(p as never))).toEqual([false, false, true, true]);
  });

  it('says when in words, for the banner and the toast', () => {
    expect(whenWords(presetTrigger('in-1h', NOW), NOW)).toBe('today at 15:31');
    expect(whenWords(presetTrigger('tomorrow', NOW), NOW)).toBe('tomorrow at 9:00');
    expect(whenWords(presetTrigger('daily', NOW), NOW)).toBe('every day at 9:00');
    expect(whenWords(presetTrigger('weekdays', NOW), NOW)).toBe('every weekday at 9:00');
    expect(whenWords({ kind: 'once', at: isoLocal(new Date(2026, 10, 20, 9, 0).getTime()), missed: 'catch-up' }, NOW)).toMatch(/^on Fri 20 Nov at 9:00$/);
  });

  it('each preset makes a sentinel the daemon takes', () => {
    for (const p of schedulePresets(NOW)) {
      expect(SentinelDraftSchema.safeParse(scheduleDraft({ trigger: presetTrigger(p, NOW), prompt: 'Send XYZ', ref: REF })).success).toBe(true);
      expect(presetHint(p, NOW)).toMatch(/\d:\d\d$/);
    }
  });
});
