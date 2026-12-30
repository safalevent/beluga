import { createHash } from 'node:crypto';
import ICAL from 'ical.js';
import { atWall, isZone } from '../clock.js';
import { CALENDAR_BEFORE, type CalendarTrigger, secretName } from './kinds.js';
import { MINUTE, type TriggerContext, type TriggerDeps, type TriggerEvent, clip, startPolling } from './types.js';

/**
 * An event in a calendar starts soon (docs/sentinel.md §1): its private iCal address (a secret, so
 * only a variable holds it) is read every 5 minutes, and the clock is looked at every minute.
 * Repeating events are worked out on the wall clock of their own time zone; one that was moved counts
 * at its new time, a cancelled one not at all. Each occurrence fires once, also when it is moved
 * after that. The cursor is the occurrences that fired; the first look only notes what is about to start.
 */

export interface Occurrence {
  /** The event and which of its repeats, whatever time it was moved to. */
  readonly key: string;
  readonly start: number;
  readonly end?: number;
  readonly allDay: boolean;
  readonly title: string;
  readonly location?: string;
  readonly description?: string;
  readonly organizer?: string;
  readonly url?: string;
  readonly repeats: boolean;
}

export interface CalendarCursor {
  /** Occurrence → when it started. */
  readonly done: Readonly<Record<string, number>>;
}

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const READ_EVERY_MS = 5 * MINUTE;
/** How far ahead a calendar is worked out each time it is read. */
const AHEAD_MS = DAY;
/** A calendar that doesn't answer is still followed as it was for this long. */
const STALE_MS = 6 * HOUR;
/** Looked at late, an event still counts this long after it began. */
const GRACE_MS = 2 * MINUTE;
const DONE_KEPT_MS = 60 * DAY;
const DONE_MAX = 1000;
/** Repeats walked through for one event: thirty years of days, or ten of hours. */
const REPEATS_MAX = 100_000;
const TEXT_MAX = 20_000_000;

const keyOf = (uid: string, repeat: number | undefined): string => createHash('sha256').update(`${uid}\n${repeat ?? ''}`).digest('base64url').slice(0, 16);

/** The moment a calendar's time stands for: in its named zone, in the zone the calendar describes, or here. */
function momentOf(t: ICAL.Time, tzid: string | undefined, here?: string): number {
  if (t.isDate) return atWall(t.year, t.month - 1, t.day, 0, 0, here);
  if (t.zone === ICAL.Timezone.utcTimezone) return t.toUnixTime() * 1000;
  if (tzid && isZone(tzid)) return atWall(t.year, t.month - 1, t.day, t.hour, t.minute, tzid) + t.second * 1000;
  if (tzid && t.zone && t.zone !== ICAL.Timezone.localTimezone) return t.toUnixTime() * 1000;
  return atWall(t.year, t.month - 1, t.day, t.hour, t.minute, here) + t.second * 1000;
}

const timeOf = (c: ICAL.Component, name: string): { readonly time: ICAL.Time; readonly tzid?: string } | undefined => {
  const prop = c.getFirstProperty(name);
  const time = prop?.getFirstValue();
  if (!prop || !(time instanceof ICAL.Time)) return undefined;
  const tzid = prop.getParameter('tzid');
  return { time, ...(typeof tzid === 'string' ? { tzid } : {}) };
};
const textOf = (c: ICAL.Component, name: string): string | undefined => {
  const v = c.getFirstPropertyValue(name);
  return v === null || v === undefined ? undefined : String(v).trim() || undefined;
};

/** What starts in a calendar between two moments. `here`: the zone of times that name none (this computer's). */
export function occurrencesIn(ics: string, from: number, to: number, here?: string): Occurrence[] {
  const roots = ICAL.parse(ics) as unknown[];
  const calendars = (Array.isArray(roots[0]) ? roots : [roots]).map((r) => new ICAL.Component(r as unknown[]));
  const masters: ICAL.Component[] = [];
  /** Repeats that were changed on their own, by event and the moment they stood at. */
  const changed = new Map<string, Map<number, ICAL.Component>>();
  for (const v of calendars.flatMap((c) => c.getAllSubcomponents('vevent'))) {
    const at = timeOf(v, 'recurrence-id');
    if (!at) {
      masters.push(v);
      continue;
    }
    const uid = textOf(v, 'uid') ?? '';
    const own = changed.get(uid) ?? new Map<number, ICAL.Component>();
    changed.set(uid, own.set(momentOf(at.time, at.tzid, here), v));
  }
  const out: Occurrence[] = [];
  const add = (v: ICAL.Component, start: number, repeat: number | undefined, repeats: boolean): void => {
    if (start < from || start > to || textOf(v, 'status')?.toUpperCase() === 'CANCELLED') return;
    const first = timeOf(v, 'dtstart')!;
    const last = timeOf(v, 'dtend');
    const long = last ? momentOf(last.time, last.tzid ?? first.tzid, here) - momentOf(first.time, first.tzid, here) : undefined;
    const [location, description, organizer, url] = ['location', 'description', 'organizer', 'url'].map((n) => textOf(v, n));
    out.push({
      key: keyOf(textOf(v, 'uid') ?? `${textOf(v, 'summary')} ${start}`, repeat),
      start,
      ...(long !== undefined && long >= 0 ? { end: start + long } : {}),
      allDay: first.time.isDate,
      title: textOf(v, 'summary') ?? 'An event',
      ...(location ? { location } : {}),
      ...(description ? { description } : {}),
      ...(organizer ? { organizer: organizer.replace(/^mailto:/i, '') } : {}),
      ...(url ? { url } : {}),
      repeats,
    });
  };
  for (const v of masters) {
    try {
      const first = timeOf(v, 'dtstart');
      if (!first) continue;
      const event = new ICAL.Event(v, { strictExceptions: true });
      if (!event.isRecurring()) {
        add(v, momentOf(first.time, first.tzid, here), undefined, false);
        continue;
      }
      const own = changed.get(textOf(v, 'uid') ?? '');
      const each = event.iterator();
      for (let i = 0; i < REPEATS_MAX; i++) {
        const next = each.next();
        if (!next) break;
        const at = momentOf(next, first.tzid, here);
        if (at > to) break;
        // One changed on its own is added below, at the time it has now.
        if (at >= from && !own?.has(at)) add(v, at, at, true);
      }
    } catch {
      // One event that doesn't read takes none of the others with it.
    }
  }
  for (const own of changed.values()) {
    for (const [at, v] of own) {
      const start = timeOf(v, 'dtstart');
      if (start) add(v, momentOf(start.time, start.tzid, here), at, true);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** What fires now, and the next cursor. The first look fires nothing: it notes what is about to start. */
export function calendarStep(t: CalendarTrigger, all: readonly Occurrence[], cursor: CalendarCursor | undefined, now: number): { readonly events: TriggerEvent[]; readonly cursor: CalendarCursor } {
  const before = (t.before ?? CALENDAR_BEFORE) * MINUTE;
  const match = t.match?.trim().toLowerCase();
  const due = all.filter((o) => now >= o.start - before && now < o.start + GRACE_MS && (t.allDay || !o.allDay) && (!match || o.title.toLowerCase().includes(match)));
  const fresh = due.filter((o) => cursor?.done[o.key] === undefined);
  const done = Object.fromEntries([...Object.entries(cursor?.done ?? {}).filter(([, at]) => at > now - DONE_KEPT_MS), ...fresh.map((o) => [o.key, o.start] as const)].slice(-DONE_MAX));
  if (!cursor) return { events: [], cursor: { done } };
  return { events: fresh.map((o) => eventOf(o, now)), cursor: fresh.length || Object.keys(done).length !== Object.keys(cursor.done).length ? { done } : cursor };
}

function eventOf(o: Occurrence, now: number): TriggerEvent {
  const minutes = Math.max(0, Math.round((o.start - now) / MINUTE));
  const { key: _k, start, end, ...rest } = o;
  const clock = new Date(start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return {
    summary: clip(`Calendar: ${o.title} ${o.allDay ? 'is all day' : minutes ? `starts in ${minutes} minute${minutes === 1 ? '' : 's'}, at ${clock}` : `starts now, at ${clock}`}`, 140),
    payload: { event: 'calendar', ...rest, title: clip(o.title, 300), ...(o.description ? { description: o.description.slice(0, 2000) } : {}), start: new Date(start).toISOString(), ...(end !== undefined ? { end: new Date(end).toISOString() } : {}), inMinutes: minutes },
  };
}

class CalendarTrouble extends Error {}

async function readCalendar(name: string, address: string, fetchFn: NonNullable<TriggerDeps['fetch']>): Promise<string> {
  const url = address.replace(/^webcals?:\/\//i, 'https://');
  if (!/^https:\/\/\S+$/i.test(url)) throw new CalendarTrouble(`${name} isn’t a calendar’s address: it starts with https:// or webcal://`);
  let res: Awaited<ReturnType<typeof fetchFn>>;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(30_000) });
  } catch {
    // fetch's own words can hold the address, and that is the secret.
    throw new Error('the connection failed');
  }
  if ([400, 401, 403, 404, 410].includes(res.status)) throw new CalendarTrouble(`The calendar’s address doesn’t work any more: copy its private iCal address again and put it in ${name}`);
  if (res.status >= 400) throw new Error(`it answered ${res.status}`);
  const text = await res.text();
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) throw new CalendarTrouble(`${name} is no iCal address: copy the one that ends in .ics (Google calls it “Secret address in iCal format”)`);
  if (text.length > TEXT_MAX) throw new CalendarTrouble('That calendar is too big to follow');
  return text;
}

export function startCalendar(t: CalendarTrigger, ctx: TriggerContext<CalendarCursor>, deps: TriggerDeps): () => void {
  const now = deps.now ?? Date.now;
  let read: { readonly address: string; readonly at: number; readonly print: string; readonly until: number; readonly all: readonly Occurrence[] } | undefined;
  const window = (t.before ?? CALENDAR_BEFORE) * MINUTE;
  return startPolling(
    ctx,
    async () => {
      const name = secretName(t.url);
      if (!name) return 'Put your calendar’s private iCal address in Settings › Environment, and name that variable here';
      const address = deps.env?.(ctx.sentinel.projectId, ctx.sentinel.id)[name]?.trim();
      if (!address) return `Put ${name} in Settings › Environment: your calendar’s private iCal address`;
      if (!deps.fetch) return 'A calendar needs the Beluga app';
      const at = now();
      if (read?.address !== address) read = undefined;
      if (!read || at - read.at >= READ_EVERY_MS) {
        try {
          const text = await readCalendar(name, address, deps.fetch);
          // Google stamps every event with the moment it was asked: that is no change.
          const print = createHash('sha256').update(text.replace(/^DTSTAMP.*$/gm, '')).digest('base64');
          const until = at + window + AHEAD_MS;
          const fits = read && read.print === print && read.until > at + window + HOUR;
          read = fits ? { ...read!, at } : { address, at, print, until, all: parsed(text, at - HOUR, until) };
        } catch (err) {
          if (err instanceof CalendarTrouble) return err.message;
          if (!read || at - read.at > STALE_MS) throw err;
        }
      }
      const had = ctx.cursor();
      const { events, cursor } = calendarStep(t, read.all, had, at);
      if (cursor !== had) ctx.save(cursor);
      for (const e of events) ctx.fire(e);
      return undefined;
    },
    { everyMs: MINUTE, failing: 'The calendar didn’t answer' },
  );
}

function parsed(text: string, from: number, to: number): Occurrence[] {
  try {
    return occurrencesIn(text, from, to);
  } catch {
    throw new CalendarTrouble('That calendar doesn’t read as iCal');
  }
}
