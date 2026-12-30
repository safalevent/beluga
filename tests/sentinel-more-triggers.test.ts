import { signed } from '../src/core/outside/words.js';
import { describe, expect, it } from 'vitest';
import { cronDaily, cronProblem, cronSentence } from '../src/core/sentinel/cron.js';
import { dueNow, lastSlotAt, nextRunAt } from '../src/core/sentinel/clock.js';
import type { GitHubTrigger, ScheduleTrigger } from '../src/core/sentinel/model.js';
import { syncEntries } from '../src/core/sentinel/sync-model.js';
import { TriggerSchema } from '../src/core/sentinel/schema.js';
import { calendarStep, occurrencesIn } from '../src/core/sentinel/triggers/calendar.js';
import { lookGitHub } from '../src/core/sentinel/triggers/github.js';
import { checksStep, conflictStep, mentions } from '../src/core/sentinel/triggers/github-more.js';
import { partOf, tidy, wordsOf } from '../src/core/sentinel/triggers/imap.js';
import type { CalendarTrigger, MailTrigger } from '../src/core/sentinel/triggers/kinds.js';
import { lookLinear } from '../src/core/sentinel/triggers/linear.js';
import { type MailFolder, type MailHead, lookMail } from '../src/core/sentinel/triggers/mail.js';
import { runAt } from '../src/core/sentinel/triggers/own-doing.js';
import type { DomainState } from '../src/core/store.js';

/** The events a whale can start with beyond the first ones (docs/sentinel.md §1), and cron. */

const MIN = 60_000;
const NY = 'America/New_York';
const t = (iso: string): number => Date.parse(iso);
const iso = (ms: number | undefined): string | undefined => (ms === undefined ? undefined : new Date(ms).toISOString());
const T0 = t('2026-12-01T09:00:00Z');

describe('cron', () => {
  const cron = (expr: string, missed: ScheduleTrigger['missed'] = 'catch-up'): ScheduleTrigger => ({ kind: 'schedule', every: 'cron', at: '07:00', cron: expr, missed });

  it('reads crontab’s fields, and either day is enough when both are given', () => {
    const from = t('2026-12-01T00:00:00-05:00');
    expect(iso(nextRunAt(cron('30 9 * * mon-fri'), undefined, t('2026-12-04T10:00:00-05:00'), NY))).toBe('2026-12-07T14:30:00.000Z');
    // The 13th (a Sunday) or a Friday: the 4th comes first.
    expect(iso(nextRunAt(cron('0 0 13 * 5'), undefined, from, NY))).toBe('2026-12-04T05:00:00.000Z');
    expect(iso(nextRunAt(cron('0 0 13 12 7'), undefined, t('2026-12-06T01:00:00-05:00'), NY))).toBe('2026-12-13T05:00:00.000Z');
    // 29 February, years ahead.
    expect(iso(nextRunAt(cron('0 12 29 2 *'), undefined, from, NY))).toBe('2028-02-29T17:00:00.000Z');
  });

  it('says why an expression can’t be a schedule', () => {
    for (const bad of ['', '* * * *', '60 * * * *', '*/0 * * * *', '5-1 * * * *', '0 0 30 2 *', '0 0 31 4,6 *', 'a * * * *', '1/2/3 * * * *']) expect(cronProblem(bad), bad).toBeTruthy();
    expect(TriggerSchema.safeParse(cron('0 0 30 2 *')).success).toBe(false);
    expect(TriggerSchema.safeParse(cron('0 0 28 2 *')).success).toBe(true);
    // A day of the week still comes, whatever the day of the month.
    expect(cronProblem('0 0 30 2 1')).toBeUndefined();
  });

  it('keeps the clock’s rules when the clocks change', () => {
    // 2:30 doesn't happen on 8 March: it runs at 3:30, once, and 3:05 still comes before it.
    const skip = cron('5,45 2,3 * * *');
    const seen: Array<string | undefined> = [];
    for (let at = t('2026-03-08T00:00:00-05:00'), i = 0; i < 5; i++) seen.push(iso((at = nextRunAt(skip, at, at, NY)!)));
    expect(seen).toEqual(['2026-03-08T07:05:00.000Z', '2026-03-08T07:45:00.000Z', '2026-03-09T06:05:00.000Z', '2026-03-09T06:45:00.000Z', '2026-03-09T07:05:00.000Z']);
    const mixed = cron('45 2 * * *');
    expect(iso(lastSlotAt(mixed, t('2026-03-08T04:00:00-04:00'), NY))).toBe('2026-03-08T07:45:00.000Z');
    // 1:30 happens twice on 1 November: the first time only.
    const twice = cron('30 1 * * *');
    const first = nextRunAt(twice, undefined, t('2026-11-01T00:00:00-04:00'), NY)!;
    expect(iso(first)).toBe('2026-11-01T05:30:00.000Z');
    expect(iso(nextRunAt(twice, first, first, NY))).toBe('2026-11-02T06:30:00.000Z');
  });

  it('catches up once for all it missed, or skips, and counts them', () => {
    const last = t('2026-12-01T09:00:00-05:00');
    const now = t('2026-12-03T10:10:00-05:00');
    expect(dueNow(cron('0 9,17 * * *'), last, now, { tz: NY })).toEqual({ kind: 'run', slot: t('2026-12-03T09:00:00-05:00'), late: true, missed: 4 });
    expect(dueNow(cron('0 9,17 * * *', 'skip'), last, now, { tz: NY })).toMatchObject({ kind: 'skip', missed: 4 });
    // Every minute, a tick late: not a missed one.
    expect(dueNow(cron('* * * * *', 'skip'), now - 2 * MIN, now + 40_000, { tz: NY })).toMatchObject({ kind: 'run', late: false });
  });

  it('says common ones in a sentence that is true, and shows the rest', () => {
    expect(cronSentence('30 9 * * 1-5')).toBe('Every weekday at 9:30');
    expect(cronSentence('*/10 * * * *')).toBe('Every 10 minutes');
    expect(cronSentence('*/15 9-17 * * 1-5')).toBe('Every 15 minutes from 9:00 to 17:59 on weekdays');
    expect(cronSentence('0 */2 * * *')).toBe('Every 2 hours');
    // Not even round the hour, a month left out, both days given: nothing simple is claimed.
    for (const odd of ['*/7 * * * *', '0 9 * 1-6 *', '0 0 13 * 5', '0 9 1,15 * *', '0 1-23/2 * * *']) expect(cronSentence(odd)).toBe(`On the cron schedule ${odd}`);
    expect(cronDaily('*/30 * * * *')).toBe(48);
  });
});

describe('GitHub, what people do', () => {
  const repo = { host: 'github.com', owner: 'acme', repo: 'api', url: 'https://github.com/acme/api' };
  const comment = (id: number, who: string, at: number, body = 'Looks wrong') => ({ id, user: { login: who }, body, created_at: iso(at), html_url: `https://github.com/acme/api/pull/7#issuecomment-${id}` });
  const gh = (comments: unknown[]) => async (args: readonly string[]) => (args.at(-1) === 'user' ? '{"login":"Lena"}' : JSON.stringify(comments));

  it('leaves out what your own account wrote unless told not to, and then what a run of its own wrote', async () => {
    const comments = [comment(1, 'max', T0 - MIN)];
    const run = gh(comments);
    const what: GitHubTrigger = { kind: 'github', what: 'commented' };
    const first = await lookGitHub(what, repo, undefined, run, T0);
    expect(first.events).toEqual([]);
    comments.unshift(comment(3, 'max', T0 + 2 * MIN), comment(2, 'lena', T0 + MIN));
    // What a whale answered from somebody's account is nobody's comment.
    comments.unshift(comment(4, 'max', T0 + 2 * MIN, signed('All fine.', 'Pearl', 'max', 're=3')));
    const next = await lookGitHub(what, repo, first.cursor, run, T0 + 3 * MIN);
    expect(next.events.map((e) => (e.payload as { author: string }).author)).toEqual(['max']);
    expect((await lookGitHub(what, repo, next.cursor, run, T0 + 5 * MIN)).events).toEqual([]);
    // Yours count too now: the one written while this whale ran is said to be its run's.
    const st = { sentinel: { runs: [{ id: 'r1', sentinelId: 'sn1', state: 'done', startedAt: T0 + 30_000, endedAt: T0 + MIN }] } } as unknown as DomainState;
    const all = await lookGitHub({ ...what, skipOwn: false }, repo, first.cursor, run, T0 + 3 * MIN, (f, yours) => (yours ? runAt(st, 'sn1', f.at, T0 + 3 * MIN) : undefined));
    expect(all.events.map((e) => e.from)).toEqual([{ sentinelId: 'sn1', runId: 'r1' }, undefined]);
  });

  it('takes what your account did in a run that this whale led to for that run’s', () => {
    const st = { sentinel: { runs: [{ id: 'b', sentinelId: 'other', chain: ['sn1'], state: 'running', startedAt: T0 }, { id: 'c', sentinelId: 'third', state: 'running', startedAt: T0 }] } } as unknown as DomainState;
    expect(runAt(st, 'sn1', T0 + MIN, T0 + 2 * MIN)).toEqual({ sentinelId: 'other', runId: 'b' });
    expect(runAt(st, 'sn1', T0 - 5 * MIN, T0 + 2 * MIN)).toBeUndefined();
  });

  it('a conflict fires on the change, and “not known yet” is neither', () => {
    const before = { since: T0 };
    expect(conflictStep(undefined, 'UNKNOWN', T0 - MIN, before)).toEqual({ fires: false });
    // One from before, first known to be in conflict: nothing changed that we saw.
    expect(conflictStep(undefined, 'CONFLICTING', T0 - MIN, before)).toEqual({ state: 'conflict', fires: false });
    expect(conflictStep('ok', 'UNKNOWN', T0 - MIN, before)).toEqual({ state: 'ok', fires: false });
    expect(conflictStep('ok', 'CONFLICTING', T0 - MIN, before)).toEqual({ state: 'conflict', fires: true });
    expect(conflictStep('conflict', 'UNKNOWN', T0 - MIN, before)).toEqual({ state: 'conflict', fires: false });
    expect(conflictStep('conflict', 'CONFLICTING', T0 - MIN, before)).toEqual({ state: 'conflict', fires: false });
  });

  it('checks fire once for a result, and again when a re-run fails again', () => {
    const going = checksStep(undefined, 'a', 'going', true);
    const failed = checksStep(going.state, 'a', 'failed', false);
    expect(failed.fires).toBe(true);
    expect(checksStep(failed.state, 'a', 'failed', false).fires).toBe(false);
    const again = checksStep(checksStep(failed.state, 'a', 'going', false).state, 'a', 'failed', false);
    expect(again.fires).toBe(true);
    const passed = checksStep(again.state, 'a', 'passed', false);
    expect(passed.fires).toBe(true);
    // A later workflow of the same commit starts and passes: it passed already.
    expect(checksStep(checksStep(passed.state, 'a', 'going', false).state, 'a', 'passed', false).fires).toBe(false);
    expect(checksStep(passed.state, 'b', 'passed', false).fires).toBe(true);
    // An old pull request that comes into the list.
    expect(checksStep(undefined, 'a', 'passed', false).fires).toBe(false);
  });

  it('reads a mention as GitHub does', () => {
    expect(mentions('hey @Lena, look', 'lena')).toBe(true);
    for (const no of ['@lena-k look', 'me@lena.dev', 'lena look', '@acme/lena', undefined]) expect(mentions(no, 'lena')).toBe(false);
  });
});

describe('Linear', () => {
  it('fires a move into the state once, from the history, and nothing on the first look', async () => {
    const history: unknown[] = [{ id: 'h0', createdAt: iso(T0 - MIN), toState: { name: 'In Review' }, actor: { id: 'u2', name: 'Max' } }];
    const call = async () => ({ viewer: { id: 'me' }, issues: { nodes: [{ id: 'i1', identifier: 'ENG-4', title: 'Refunds', state: { name: 'Done' }, team: { key: 'ENG' }, history: { nodes: history } }] } });
    const what = { kind: 'linear', what: 'state', state: 'in review' } as const;
    const first = await lookLinear(what, undefined, call, T0);
    expect(first.events).toEqual([]);
    history.unshift({ id: 'h2', createdAt: iso(T0 + 2 * MIN), toState: { name: 'Done' }, actor: { id: 'u2' } }, { id: 'h1', createdAt: iso(T0 + MIN), fromState: { name: 'Todo' }, toState: { name: 'In Review' }, actor: { id: 'me', name: 'Lena' } });
    const next = await lookLinear(what, first.cursor, call, T0 + 3 * MIN, () => ({ sentinelId: 'sn1' }));
    expect(next.events.map((e) => [e.summary, e.from])).toEqual([['Linear: ENG-4 moved to In Review: Refunds', { sentinelId: 'sn1' }]]);
    expect((await lookLinear(what, next.cursor, call, T0 + 5 * MIN)).events).toEqual([]);
  });
});

describe('mail', () => {
  const what: MailTrigger = { kind: 'mail', provider: 'gmail', user: 'lena@acme.dev', password: '$MAIL_PASSWORD', subject: 'invoice' };
  const head = (uid: number, subject: string): MailHead => ({ uid, from: 'Max <max@acme.dev>', address: 'max@acme.dev', subject });
  const folder = (validity: string, mails: MailHead[]): MailFolder => ({ validity, next: (mails.at(-1)?.uid ?? 0) + 1, heads: async (after, max) => mails.filter((m) => m.uid > after).slice(0, max), text: async (uid) => `text ${uid}`, close: async () => undefined });

  it('fires each new match once, goes on after many, and starts over when the server numbers its mail anew', async () => {
    const first = await lookMail(what, undefined, folder('1', [head(4, 'Invoice 4')]));
    expect(first).toEqual({ events: [], cursor: { validity: '1', uid: 4 } });
    const many = [head(4, 'Invoice 4'), head(6, 'Lunch?'), ...Array.from({ length: 25 }, (_, i) => head(10 + i, `Your INVOICE ${i}`))];
    const next = await lookMail(what, first.cursor, folder('1', many));
    expect(next.events).toHaveLength(20);
    expect(next.events[0]!.payload).toMatchObject({ from: 'Max <max@acme.dev>', subject: 'Your INVOICE 0', text: 'text 10' });
    const rest = await lookMail(what, next.cursor, folder('1', many));
    expect(rest.events).toHaveLength(5);
    expect((await lookMail(what, rest.cursor, folder('1', many))).events).toEqual([]);
    expect(await lookMail(what, rest.cursor, folder('2', [head(1, 'Invoice 1')]))).toEqual({ events: [], cursor: { validity: '2', uid: 1 } });
  });

  it('keeps a pasted password out of the trigger', () => {
    for (const password of ['abcdefghijklmnop', '$abcdefghijklmnop', 'abcd efgh ijkl mnop', 'MAIL_PASSWORD']) expect(TriggerSchema.safeParse({ ...what, password }).success).toBe(false);
    expect(TriggerSchema.safeParse(what).success).toBe(true);
    expect(TriggerSchema.safeParse({ kind: 'calendar', url: 'https://calendar.google.com/private.ics' }).success).toBe(false);
  });

  it('takes the words of a mail, never an attachment’s', () => {
    const tree = { type: 'multipart/mixed', childNodes: [{ type: 'text/plain', part: '1', disposition: 'attachment' }, { type: 'multipart/alternative', part: '2', childNodes: [{ type: 'text/html', part: '2.1' }] }] };
    expect(partOf(tree, 'text/plain')).toBeUndefined();
    expect(partOf(tree, 'text/html')).toBe('2.1');
    expect(tidy(wordsOf('<style>p{}</style><p>Hi&nbsp;Lena</p><p>Due &lt;today&gt;</p><script>x()</script>'))).toBe('Hi Lena\nDue <today>');
  });
});

describe('calendar', () => {
  const ics = (...events: string[][]): string => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n');
  const what: CalendarTrigger = { kind: 'calendar', url: '$CALENDAR_URL' };
  const starts = (text: string, from: string, to: string): Array<string | undefined> => occurrencesIn(text, t(from), t(to), 'Europe/Berlin').map((o) => iso(o.start));

  it('keeps a repeating event on its own wall clock, with moved, cancelled and left out repeats', () => {
    const text = ics(
      ['UID:a', 'SUMMARY:Standup', 'DTSTART;TZID=America/New_York:20261026T090000', 'DTEND;TZID=America/New_York:20261026T091500', 'RRULE:FREQ=DAILY', 'EXDATE;TZID=America/New_York:20261030T090000'],
      ['UID:a', 'SUMMARY:Standup', 'RECURRENCE-ID;TZID=America/New_York:20261029T090000', 'DTSTART;TZID=America/New_York:20261029T150000'],
      ['UID:a', 'SUMMARY:Standup', 'STATUS:CANCELLED', 'RECURRENCE-ID;TZID=America/New_York:20261031T090000', 'DTSTART;TZID=America/New_York:20261031T090000'],
    );
    // New York's clocks go back on 1 November: 9:00 is 13:00Z before, 14:00Z after.
    expect(starts(text, '2026-10-28T00:00:00Z', '2026-11-02T23:00:00Z')).toEqual(['2026-10-28T13:00:00.000Z', '2026-10-29T19:00:00.000Z', '2026-11-01T14:00:00.000Z', '2026-11-02T14:00:00.000Z']);
  });

  it('reads a zone the calendar describes itself, a time with no zone, and a day', () => {
    const zone = ['BEGIN:VTIMEZONE', 'TZID:Office Time', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0300', 'TZOFFSETTO:+0300', 'END:STANDARD', 'END:VTIMEZONE'];
    const text = ics(['UID:b', 'DTSTART;TZID=Office Time:20261201T120000'], ['UID:c', 'DTSTART:20261201T120000'], ['UID:d', 'DTSTART;VALUE=DATE:20261202']).replace('BEGIN:VEVENT', `${zone.join('\r\n')}\r\nBEGIN:VEVENT`);
    expect(starts(text, '2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z')).toEqual(['2026-12-01T09:00:00.000Z', '2026-12-01T11:00:00.000Z', '2026-12-01T23:00:00.000Z']);
  });

  it('fires each occurrence once, also when it moves after that, and leaves out all-day events', () => {
    const at = (hhmm: string, date = '20261201') => occurrencesIn(ics(['UID:e', 'SUMMARY:Review', `DTSTART:${date}T${hhmm}00Z`], ['UID:f', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261201']), T0 - 24 * 60 * MIN, T0 + 24 * 60 * MIN, 'UTC');
    // The first look only notes what is about to start.
    const first = calendarStep(what, at('0905'), undefined, T0);
    expect(first.events).toEqual([]);
    expect(calendarStep(what, at('0905'), first.cursor, T0 + MIN).events).toEqual([]);
    const quiet = calendarStep(what, at('0930'), undefined, T0);
    expect(calendarStep(what, at('0930'), quiet.cursor, T0 + 19 * MIN).events).toEqual([]);
    const due = calendarStep(what, at('0930'), quiet.cursor, T0 + 20 * MIN);
    expect(due.events.map((e) => (e.payload as { title: string; inMinutes: number }).inMinutes)).toEqual([10]);
    expect(calendarStep(what, at('1000'), due.cursor, T0 + 55 * MIN).events).toEqual([]);
    // Long over when it is looked at again.
    expect(calendarStep(what, at('0930'), quiet.cursor, T0 + 45 * MIN).events).toEqual([]);
  });
});

it('a factory’s list keeps the whales it can read beside one from a newer Beluga', () => {
  const entry = (id: string, trigger: unknown) => ({ sentinel: { id, name: id, trigger, createdAt: 1, updatedAt: 1 }, mine: true, owner: 'Lena', access: 'private', runs: [], metrics: [] });
  const { entries, unread } = syncEntries([entry('sn_a', { kind: 'manual' }), entry('sn_b', { kind: 'tomorrow' }), 7]);
  expect([entries.map((e) => e.sentinel.id), unread]).toEqual([['sn_a'], ['sn_b']]);
});
