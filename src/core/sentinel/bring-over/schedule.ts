import { cronProblem } from '../cron.js';
import { SCHEDULE_HOURS, SCHEDULE_MINUTES, type ScheduleHours, type ScheduleMinutes, type ScheduleTrigger, type Trigger } from '../model.js';

/**
 * When a bot of another app runs, as a whale's trigger. Only what comes out the same is mapped:
 * anything else says why it isn't, and is never rounded to something near. Pure.
 */

export type Mapped = { readonly said: string; readonly trigger: Trigger } | { readonly said: string; readonly why: string };

const MIN = 60_000;
const DAY_MIN = 24 * 60;
const DAYS: Readonly<Record<string, number>> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const NO_MATCH = 'A whale has no schedule like this one. Tell it in its chat when to run';

const two = (n: number): string => String(n).padStart(2, '0');
const hhmm = (h: number, m: number): string => `${two(h)}:${two(m)}`;
const every = (t: Omit<ScheduleTrigger, 'kind' | 'missed'>): Trigger => ({ kind: 'schedule', missed: 'catch-up', ...t });
const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);
const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const whole = (field: string, max: number): number | undefined => (/^\d{1,2}$/.test(field) && Number(field) <= max ? Number(field) : undefined);

/** The days of a cron's last field ("1-5", "MON,WED", "7"): none when it isn't a plain list. */
function daysOf(field: string): number[] | undefined {
  const day = (w: string): number | undefined => DAYS[w.toLowerCase()] ?? whole(w, 7);
  const out: number[] = [];
  for (const part of field.split(',')) {
    const [from, to, more] = part.split('-').map(day);
    if (from === undefined || more !== undefined || (part.includes('-') && (to === undefined || to < from))) return undefined;
    for (let d = from; d <= (to ?? from); d++) out.push(d % 7);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** A cron expression of five fields, or of six with the seconds at zero: as one of the plain schedules when it is one, else as itself. */
export function cronTrigger(expr: string): Trigger | undefined {
  const all = expr.trim().split(/\s+/);
  const cron = (all.length === 6 && all[0] === '0' ? all.slice(1) : all).map((f) => (f === '?' ? '*' : f)).join(' ');
  return plainTrigger(expr) ?? (cronProblem(cron) ? undefined : every({ every: 'cron', at: '00:00', cron }));
}

/** The plain schedule a cron expression is, if it is one. */
function plainTrigger(expr: string): Trigger | undefined {
  const all = expr.trim().split(/\s+/);
  const fields = all.length === 6 && all[0] === '0' ? all.slice(1) : all;
  if (fields.length !== 5) return undefined;
  const [min, hour, date, month, week] = fields as [string, string, string, string, string];
  if (month !== '*') return undefined;
  const anyDay = date === '*' && (week === '*' || week === '?');
  const step = min === '*' ? 1 : Number(/^\*\/(\d{1,2})$/.exec(min)?.[1] ?? Number.NaN);
  if (!Number.isNaN(step)) return anyDay && hour === '*' && (SCHEDULE_MINUTES as readonly number[]).includes(step) ? every({ every: 'minutes', at: '00:00', minutes: step as ScheduleMinutes }) : undefined;
  const m = whole(min, 59);
  if (m === undefined) return undefined;
  const hours = hour === '*' ? 1 : Number(/^\*\/(\d{1,2})$/.exec(hour)?.[1] ?? Number.NaN);
  if (!Number.isNaN(hours)) return anyDay && (SCHEDULE_HOURS as readonly number[]).includes(hours) ? every({ every: 'hours', at: hhmm(0, m), hours: hours as ScheduleHours }) : undefined;
  const h = whole(hour, 23);
  if (h === undefined) return undefined;
  const at = hhmm(h, m);
  if (anyDay) return every({ every: 'day', at });
  if (date === '*') {
    const days = daysOf(week);
    return days && (days.length === 7 ? every({ every: 'day', at }) : every({ every: 'week', at, days }));
  }
  const d = whole(date, 28);
  return d && (week === '*' || week === '?') ? every({ every: 'month', at, day: d }) : undefined;
}

/** Every so many minutes; `from`: a moment it runs at, which gives the time of day for a day or a week. */
function everyTrigger(minutes: number, from: number | undefined): Trigger | undefined {
  if ((SCHEDULE_MINUTES as readonly number[]).includes(minutes)) return every({ every: 'minutes', at: '00:00', minutes: minutes as ScheduleMinutes });
  if (minutes % 60 === 0 && (SCHEDULE_HOURS as readonly number[]).includes(minutes / 60)) return every({ every: 'hours', at: '00:00', hours: (minutes / 60) as ScheduleHours });
  if (from === undefined) return undefined;
  const on = new Date(from);
  const at = hhmm(on.getHours(), on.getMinutes());
  if (minutes === DAY_MIN) return every({ every: 'day', at });
  return minutes === 7 * DAY_MIN ? every({ every: 'week', at, days: [on.getDay()] }) : undefined;
}

const lengthWords = (minutes: number): string => (minutes % DAY_MIN === 0 ? `every ${minutes / DAY_MIN} d` : minutes % 60 === 0 ? `every ${minutes / 60} h` : `every ${Math.round(minutes * 100) / 100} min`);

export interface MapWith {
  readonly now: number;
  /** This computer's time zone: a whale here goes by its clock. */
  readonly zone: string;
  /** A moment without a zone is UTC (one app writes it so), not this computer's time. */
  readonly bareIsUtc?: boolean;
  /** When it runs next, as that app worked it out. */
  readonly next?: number | undefined;
  /** The job's own time zone, where it stands beside the schedule. */
  readonly tz?: string | undefined;
}

const sameZone = (a: string, b: string): boolean => {
  const known = (z: string): string => {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: z }).resolvedOptions().timeZone;
    } catch {
      return z;
    }
  };
  return known(a) === known(b);
};

/** A job's `schedule`, of either app: an object with a kind, or the words it was given ("0 9 * * *", "every 2h"). */
export function mapSchedule(schedule: unknown, w: MapWith): Mapped {
  if (typeof schedule === 'string') {
    const said = schedule.trim();
    const length = /^(?:every\s+)?(\d+)\s*(m|h|d)(?:in(?:ute)?s?|(?:ou)?rs?|ays?)?$/i.exec(said);
    if (length) return mapSchedule({ kind: 'interval', minutes: Number(length[1]) * { m: 1, h: 60, d: DAY_MIN }[length[2]!.toLowerCase() as 'm' | 'h' | 'd'] }, w);
    return /^\d{4}-\d\d-\d\d/.test(said) ? mapSchedule({ kind: 'at', at: said }, w) : mapSchedule({ kind: 'cron', expr: said }, w);
  }
  if (!isRecord(schedule)) return { said: 'No time', why: 'Its file doesn’t say when it runs' };
  const kind = text(schedule.kind);
  if (kind === 'cron') {
    const said = text(schedule.expr);
    const tz = text(schedule.tz) || w.tz;
    const trigger = cronTrigger(said);
    if (!trigger) return { said: said || 'No time', why: NO_MATCH };
    const onTheClock = trigger.kind === 'schedule' && trigger.every !== 'minutes';
    return tz && onTheClock && !sameZone(tz, w.zone) ? { said: `${said} (${tz})`, why: `It goes by the clock of ${tz}, and a whale goes by this computer’s` } : { said, trigger };
  }
  if (kind === 'every' || kind === 'interval') {
    const minutes = kind === 'every' ? (number(schedule.everyMs) ?? 0) / MIN : (number(schedule.minutes) ?? 0);
    if (minutes <= 0) return { said: 'No time', why: 'Its file doesn’t say when it runs' };
    const trigger = everyTrigger(minutes, w.next ?? number(schedule.anchorMs));
    return trigger ? { said: lengthWords(minutes), trigger } : { said: lengthWords(minutes), why: NO_MATCH };
  }
  if (kind === 'at' || kind === 'once') {
    const said = text(schedule.at) || text(schedule.run_at);
    const bare = /T\d\d:\d\d[\d:.]*$/.test(said);
    const at = number(schedule.atMs) ?? Date.parse(bare && w.bareIsUtc ? `${said}Z` : said);
    if (Number.isNaN(at)) return { said: said || 'No time', why: 'Its file doesn’t say when it runs' };
    return at <= w.now ? { said: said || new Date(at).toISOString(), why: 'That moment is over' } : { said: said || new Date(at).toISOString(), trigger: { kind: 'once', at: new Date(at).toISOString(), missed: 'catch-up' } };
  }
  return { said: kind || 'No time', why: 'It starts from something that happens in that app, not at a time' };
}
