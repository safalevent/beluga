import { type ParsedResult, casual } from 'chrono-node/en';
import { EVENING, type Moment, MORNING_HOUR, momentAt } from './schedule-model.js';

/**
 * A time in plain words at the start of a schedule's message: "in 10 minutes check the build"
 * sends "check the build" in ten minutes. chrono-node finds the time; the rules here say whether it's
 * one you meant. A phrase that may well be the message's own ("Tomorrow's notes", "Sun is out", "10
 * files") or that repeats ("at 9 every day") is left alone: a time missed shows in the box and is
 * picked in a click, one misread sends the wrong words. Pure: tests/mac-schedule-sheet.test.ts.
 */

/** A time read off the start of a message. */
export interface SpokenTime {
  readonly moment: Moment;
  /** When that is, from the `now` it was read at. */
  readonly at: number;
  /** The words that say it ("in 10 minutes"). */
  readonly phrase: string;
  /** Where they are in the text it was read from, spaces before them and all. */
  readonly span: { readonly start: number; readonly end: number };
  /** What's left to send, without the comma, colon or "to" in between ('' for none). */
  readonly message: string;
}

/** How much of the message is searched: longer than any time phrase, so a long message costs nothing. */
const HEAD = 80;
const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;

const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const PERIOD = `(?:minute|hour|day|morning|evening|night|week|weekday|weekend|month|${WEEKDAY})s?`;
const re = (source: string): RegExp => new RegExp(source, 'i');

/** Words that start a time you mean to set, whatever follows. */
const OPENS = /^(?:in|at|on|next|this|today|tomorrow|tmrw?|tonight|the day after tomorrow)\b|^\d{4}-\d\d-\d\d|^\d{1,2}(?::\d\d|\s*[ap]\.?m\b)|\sfrom now$/i;
/** A day by its name or date alone: a time only with a clock time or a mark after it ("friday, …"). */
const NAMES_DAY = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)/i;
/** Whole weeks and months (no day to send on), seconds, and 3/4 (a fraction, or whose day and month?). */
const VAGUE = /^(?:this|next)\s+(?:week|month|quarter|year)\b|^in\b.*(?:\bsec(?:ond)?s?|\ds)$|\d\/\d/i;
/** An amount from now, with no clock time of its own ("in 3 days", not "in 3 days at 9"). */
const AMOUNT = /^in\s.*(?:\d|\b)(?:m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|months?)$|\sfrom now$/i;
/** The part of the day, and when it starts. */
const PART = /\b(?:morning|afternoon|evening|night|tonight)\b/i;
const PART_HOURS: Record<string, number> = { morning: MORNING_HOUR, afternoon: 15, evening: EVENING, night: 20, tonight: 20 };
const TODAY = /^(?:today|tonight|this\s+(?:morning|afternoon|evening))\b/i;
/** A clock number that stands alone after a day is the message's ("tomorrow 10 files need review"), not one after "at". */
const LOOSE_NUMBER = /\s+\d{1,2}$/;
const AT_NUMBER = /\bat\s+\d{1,2}$/i;

/** The phrase ends here: the message's end, a space, or a mark before one (not "tomorrow's"). */
const ENDS = /^(?:$|\s|[,:;.!–—-](?:\s|$))/;
/** The phrase was the start of a sentence, of a second time, or of a longer one it isn't read with. */
const GOES_ON = /^\s+(?:or|and|of|is|was|are|were|will|has|had|per|percent|until|till|through|in\s+the\s+(?:morning|afternoon|evening)|at\s+night)\b/i;
const BETWEEN = /^\s*(?:[,:;.!–—-]+\s*)?(?:to(?:\s+|$))?/i;

const REPEATS_NEXT = re(`^[\\s,]*(?:(?:every|each)\\b|(?:on\\s+)?(?:weekdays|weekends|${WEEKDAY}s)\\b)`);
const REPEATS = re(`\\b(?:every|each)\\s+(?:other\\s+|\\d+\\s+)?${PERIOD}\\b`);
const REPEATS_CLOCK = /^\s*(?:hourly|daily|weekly|monthly)\b|\b(?:hourly|daily|weekly|monthly)[.!]?$/i;

/** A quick first look: whether `text` may start with a time at all (most messages don't, and chrono isn't asked). */
const MAY_START = /^\s*(?:in|at|on|next|this|today|tomorrow|tmrw?|tonight|the\b|\d|(?:mon|tue|wed|thu|fri|sat|sun)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i;
export const mayStartWithTime = (text: string): boolean => MAY_START.test(text);

/** The time `text` starts with, and the message after it; none when it starts with no time ahead of now. */
export function spokenTime(text: string, now: number): SpokenTime | undefined {
  const words = text.trim();
  const found = timePhrase(words.slice(0, HEAD), now);
  if (!found) return undefined;
  const { phrase, time } = found;
  const after = words.slice(phrase.length);
  const amount = AMOUNT.test(phrase);
  if (!ENDS.test(after) || GOES_ON.test(after) || !meant(phrase, time, after) || repeats(after, time, amount)) return undefined;
  const moment = amount ? amountOf(time, now) : momentOf(phrase, time, now);
  const at = moment && momentAt(moment, now);
  if (!moment || at === undefined) return undefined;
  const start = text.length - text.trimStart().length;
  return { moment, at, phrase, span: { start, end: start + phrase.length }, message: after.replace(BETWEEN, '') };
}

/**
 * The time words that end right before `at` (where a Space was typed), when the message starts with
 * them: only marks ("friday,") may come between them and `at`. None when the words go on past them.
 */
export function phraseBefore(text: string, at: number, now: number): string | undefined {
  const head = text.slice(0, at);
  const time = spokenTime(head, now);
  if (!time || !/^[,:;.!–—-]*$/.test(head.slice(time.span.end))) return undefined;
  return heldPhrase(text, time.phrase, now) ? time.phrase : undefined;
}

/** The time `phrase` says while `text` still starts with it, and the message after it; none once its words changed. */
export function heldPhrase(text: string, phrase: string, now: number): SpokenTime | undefined {
  const start = text.length - text.trimStart().length;
  const end = start + phrase.length;
  const after = text.slice(end);
  if (text.slice(start, end) !== phrase || !ENDS.test(after)) return undefined;
  // A day by its name is a time only with its mark ("friday, …").
  const time = spokenTime(phrase + (/^[,:;–—-]/.exec(after)?.[0] ?? ''), now);
  if (time?.phrase !== phrase) return undefined;
  return { ...time, span: { start, end }, message: after.replace(BETWEEN, '') };
}

/** The time chrono reads at the very start of `head`. */
function timePhrase(head: string, now: number): { readonly phrase: string; readonly time: ParsedResult } | undefined {
  const time = casual.parse(head, new Date(now), { forwardDate: true })[0];
  // It leaves the "at" of "at noon" and the "on" of "on dec 24" out of its match, and takes the comma of "friday, …".
  if (!time || time.end || !/^(?:(?:at|on)\s+)?$/i.test(head.slice(0, time.index))) return undefined;
  const phrase = head.slice(0, time.index + time.text.length).replace(/[\s,]+$/, '');
  return time.start.isCertain('hour') && LOOSE_NUMBER.test(phrase) && !AT_NUMBER.test(phrase) ? timePhrase(phrase.replace(LOOSE_NUMBER, ''), now) : { phrase, time };
}

/** Whether the phrase is a time you set, not words that happen to hold one. */
function meant(phrase: string, { start }: ParsedResult, after: string): boolean {
  if (VAGUE.test(phrase)) return false;
  const clock = start.isCertain('hour');
  if (!clock && !AMOUNT.test(phrase) && !PART.test(phrase) && !saysDay(start)) return false;
  if (OPENS.test(phrase)) return clock || !/^today$/i.test(phrase);
  return NAMES_DAY.test(phrase) && saysDay(start) && (clock || (/day$|\d/i.test(phrase) && /^\s*[,:;–—-]/.test(after)));
}

/** Whether it goes on as a repeating schedule: that's the When chip's, never a one-time moment. */
function repeats(after: string, { start }: ParsedResult, amount: boolean): boolean {
  if (REPEATS_NEXT.test(after)) return true;
  // "in 10 minutes check the job that runs every hour": the message's own words.
  return !amount && (REPEATS.test(after) || (!saysDay(start) && REPEATS_CLOCK.test(after)));
}

/** "in 2 hours and 30 minutes" as one amount, so it counts from when you press Schedule. */
function amountOf({ start }: ParsedResult, now: number): Moment {
  const minutes = Math.round((start.date().getTime() - now) / MINUTE);
  // chrono knows the hour of "in 2 hours", not of "in 2 days".
  if (!start.isCertain('hour')) return { by: 'in', amount: Math.round(minutes / DAY_MINUTES), unit: 'days' };
  return minutes % 60 ? { by: 'in', amount: minutes, unit: 'minutes' } : { by: 'in', amount: minutes / 60, unit: 'hours' };
}

/** A day, a part of the day or a clock time as the next such moment; none when you named one gone by. */
function momentOf(phrase: string, { start }: ParsedResult, now: number): Moment | undefined {
  const day = start.date();
  const today = TODAY.test(phrase);
  // chrono moves this morning to tomorrow's once it's over.
  if (today && day.toDateString() !== new Date(now).toDateString()) return undefined;
  const at = (hour: number, days = 0): number => {
    const d = new Date(day);
    d.setDate(d.getDate() + days);
    d.setHours(hour, start.isCertain('hour') ? (start.get('minute') ?? 0) : 0, 0, 0);
    return d.getTime();
  };
  const hours = hoursOf(phrase, start, today);
  // A weekday that is today, its time still ahead, or a clock time with no day: today's before the next one.
  const back = start.isCertain('day') ? 0 : start.isCertain('weekday') ? (/\bnext\b/i.test(phrase) ? 0 : -7) : -1;
  const ahead = [...hours.map((h) => at(h, back)), ...hours.map((h) => at(h))].filter((ts) => ts > now);
  return ahead.length ? { by: 'at', at: Math.min(...ahead) } : undefined;
}

/**
 * The hours the phrase can mean. "at 5" is 5:00 or 17:00, whichever comes next; on another day it's the
 * one people are awake at (7 to 18). "05:00", "5am" and "tomorrow morning at 5" say which.
 */
function hoursOf(phrase: string, start: ParsedResult['start'], today: boolean): readonly number[] {
  const part = PART.exec(phrase)?.[0].toLowerCase();
  if (!start.isCertain('hour')) return [part ? PART_HOURS[part]! : MORNING_HOUR];
  const hour = start.get('hour')!;
  const said = part || start.isCertain('meridiem') || hour < 1 || hour > 11 || /(?:^|[\sT])0\d:\d\d/.test(phrase);
  if (said) return [hour];
  if (today || !saysDay(start)) return [hour, hour + 12];
  return [hour < 7 ? hour + 12 : hour];
}

const saysDay = (start: ParsedResult['start']): boolean => start.isCertain('day') || start.isCertain('weekday');
