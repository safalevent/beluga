/**
 * Five-field cron expressions (docs/sentinel.md §1): minute, hour, day of the month, month, day of
 * the week, as crontab reads them: lists, ranges, steps, and names for months and days. When both
 * days are given, either one is enough. In local time; clock.ts turns the times into moments, so a
 * cron schedule keeps its daylight-saving rules. Pure and browser-safe.
 */

export interface Cron {
  /** Minutes since midnight it runs at on a day it runs, earliest first. */
  readonly times: readonly number[];
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly days: readonly number[];
  /** 1–12. */
  readonly months: readonly number[];
  /** 0 Sunday … 6 Saturday. */
  readonly weekdays: readonly number[];
  /** Whether the day of the month, or the day of the week, was given at all (no `*`). */
  readonly byDay: boolean;
  readonly byWeekday: boolean;
}

/** How far a cron schedule is looked for: 29 February can be eight years away (2096 to 2104). */
export const CRON_DAYS = 366 * 8 + 31;
export const CRON_MAX = 120;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_WORDS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

interface Field {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly names?: readonly string[];
}
const FIELDS: readonly Field[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of the month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTHS },
  // 7 is Sunday too.
  { name: 'day of the week', min: 0, max: 7, names: DAYS },
];

class CronError extends Error {}

function numberIn(text: string, f: Field): number {
  const named = f.names?.indexOf(text.toLowerCase()) ?? -1;
  if (named >= 0) return named + f.min;
  const n = /^\d{1,2}$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= f.min && n <= f.max)) throw new CronError(`“${text.slice(0, 20)}” isn’t a ${f.name}: use ${f.min} to ${f.max}${f.names ? `, or ${f.names[0]} to ${f.names.at(-1)}` : ''}`);
  return n;
}

function valuesOf(text: string, f: Field): number[] {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const [range = '', step, more] = part.split('/');
    if (!range || more !== undefined || (step !== undefined && !/^[1-9]\d?$/.test(step))) throw new CronError(`“${part.slice(0, 20)}” doesn’t read as a ${f.name}: use *, 5, 1-5, 1,3 or */10`);
    const ends = range === '*' ? [String(f.min), String(f.max)] : range.split('-');
    if (ends.length > 2) throw new CronError(`“${part.slice(0, 20)}” doesn’t read as a ${f.name}: a range is like 1-5`);
    const from = numberIn(ends[0]!, f);
    // "5/10" goes on to the end, as crontab does.
    const to = ends.length === 2 ? numberIn(ends[1]!, f) : step ? f.max : from;
    if (to < from) throw new CronError(`“${range.slice(0, 20)}” runs backwards: put the smaller ${f.name} first`);
    for (let n = from; n <= to; n += Number(step ?? 1)) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function parse(expr: string): Cron {
  const parts = expr.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new CronError('A cron expression has five parts: minute, hour, day of the month, month, day of the week (like 30 9 * * 1-5)');
  const [minutes, hours, days, months, week] = FIELDS.map((f, i) => valuesOf(parts[i]!, f)) as [number[], number[], number[], number[], number[]];
  const weekdays = [...new Set(week.map((d) => d % 7))].sort((a, b) => a - b);
  // As crontab: a field that starts with * leaves the day to the other one.
  const byDay = !parts[2]!.startsWith('*');
  const byWeekday = !parts[4]!.startsWith('*');
  if (!byWeekday || !byDay) {
    const possible = months.some((m) => days.some((d) => d <= MONTH_DAYS[m - 1]!));
    if (!possible) throw new CronError('That day never comes: none of those months has it');
  }
  return { times: hours.flatMap((h) => minutes.map((m) => h * 60 + m)), minutes, hours, days, months, weekdays, byDay, byWeekday };
}

const kept = new Map<string, Cron | string>();
function read(expr: string): Cron | string {
  const had = kept.get(expr);
  if (had !== undefined) return had;
  let got: Cron | string;
  try {
    got = expr.length > CRON_MAX ? 'That cron expression is too long' : parse(expr);
  } catch (err) {
    got = err instanceof CronError ? err.message : 'That cron expression doesn’t read';
  }
  if (kept.size > 200) kept.clear();
  kept.set(expr, got);
  return got;
}

/** What an expression means; undefined: it doesn't read, or never comes. */
export function cronOf(expr: string | undefined): Cron | undefined {
  const got = read(expr ?? '');
  return typeof got === 'string' ? undefined : got;
}

/** Why an expression can't be a schedule, in words; undefined: it can. */
export function cronProblem(expr: string | undefined): string | undefined {
  const got = read(expr ?? '');
  return typeof got === 'string' ? got : undefined;
}

/** Whether it runs on a day (`month` 0–11). */
export function cronOn(c: Cron, month: number, day: number, weekday: number): boolean {
  if (!c.months.includes(month + 1)) return false;
  const inMonth = c.days.includes(day);
  const inWeek = c.weekdays.includes(weekday);
  return c.byDay && c.byWeekday ? inMonth || inWeek : inMonth && inWeek;
}

/** The fewest minutes between two of its runs on one day (a day, when there is only one). */
export function cronGap(expr: string | undefined): number {
  const times = cronOf(expr)?.times ?? [];
  return times.slice(1).reduce((least, t, i) => Math.min(least, t - times[i]!), 24 * 60);
}

/** How many times it runs on a day it runs. */
export const cronPerDay = (expr: string | undefined): number => cronOf(expr)?.times.length ?? 0;

/** How many times a day it runs on average, over a year. */
export function cronDaily(expr: string | undefined): number {
  const c = cronOf(expr);
  if (!c) return 0;
  let days = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(Date.UTC(2027, 0, 1 + i));
    if (cronOn(c, d.getUTCMonth(), d.getUTCDate(), d.getUTCDay())) days++;
  }
  return (days / 365) * c.times.length;
}

const all = (values: readonly number[], count: number): boolean => values.length === count;
const clock = (t: number): string => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
/** 0, 15, 30, 45 → 15: evenly round the whole of `size`; undefined: not evenly. */
function stepOf(values: readonly number[], size: number): number | undefined {
  const step = size / values.length;
  return Number.isInteger(step) && values.every((v, i) => v === (values[0] ?? 0) + i * step) ? step : undefined;
}

/** In a sentence when it is a common one ("Every weekday at 9:30"); else the expression itself. */
export function cronSentence(expr: string | undefined): string {
  const c = cronOf(expr);
  const plain = `On the cron schedule ${(expr ?? '').trim()}`;
  if (!c || !all(c.months, 12) || (c.byDay && c.byWeekday)) return plain;
  const everyDay = all(c.days, 31) && all(c.weekdays, 7);
  const week = [...c.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const on = everyDay
    ? 'day'
    : !all(c.days, 31)
      ? undefined
      : week.join() === '1,2,3,4,5'
        ? 'weekday'
        : week.join() === '6,0'
          ? 'weekend day'
          : `week on ${week.map((d) => DAY_WORDS[d]).join(', ')}`;
  if (c.times.length <= 3) {
    const at = c.times.map(clock);
    const times = at.length > 1 ? `${at.slice(0, -1).join(', ')} and ${at.at(-1)}` : at[0]!;
    if (on) return `Every ${on} at ${times}`;
    if (!all(c.weekdays, 7) || c.days.length > 1) return plain;
    const d = c.days[0]!;
    const th = d > 10 && d < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][d % 10] ?? 'th');
    return `Every month on the ${d}${th} at ${times}`;
  }
  if (!on) return plain;
  const days = everyDay ? '' : on.startsWith('week on ') ? ` on ${on.slice(8)}` : ` on ${on}s`;
  const minute = stepOf(c.minutes, 60);
  const hour = stepOf(c.hours, 24);
  const span = c.hours.every((h, i) => h === c.hours[0]! + i) ? ` from ${c.hours[0]}:00 to ${c.hours.at(-1)}:59` : undefined;
  const often = c.minutes.length === 1 ? undefined : minute === undefined ? undefined : minute === 1 ? 'Every minute' : c.minutes[0] === 0 ? `Every ${minute} minutes` : undefined;
  if (often) return hour === 1 ? `${often}${days}` : span ? `${often}${span}${days}` : plain;
  if (c.minutes.length !== 1) return plain;
  const past = c.minutes[0] ? ` at ${c.minutes[0]} past` : '';
  if (hour !== undefined) return c.hours[0] === 0 ? `Every ${hour === 1 ? 'hour' : `${hour} hours`}${past}${days}` : plain;
  return span ? `Every hour${past} from ${clock(c.times[0]!)} to ${clock(c.times.at(-1)!)}${days}` : plain;
}
