import { z } from 'zod';
import { THE_COMPUTER } from '../../shared/assistant.js';
import type { Late } from './model.js';

/**
 * A look that came later than it was meant to (docs/sentinel-bots.md, Late): the computer was off or
 * asleep then, or something held the sentinel back. It isn't skipped: it is done once for all it
 * missed, as soon as it can be, and whoever looks is told, since what there is to see has moved on. Pure.
 */

/** Sooner than this it isn't late: the clock is looked at every half minute, and a wake takes a moment. */
export const LATE_AFTER_MS = 10 * 60_000;

export const LateSchema = z.object({ at: z.number(), times: z.number().optional(), why: z.enum(['away', 'held']) });

const atText = (ms: number, tz?: string): string => new Date(ms).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) });

/** "45 minutes", "3 hours", "2 days": how late, roughly. */
export function lateBy(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  const of = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (min < 90) return of(min, 'minute');
  const hours = Math.round(min / 60);
  return hours < 36 ? of(hours, 'hour') : of(Math.round(hours / 24), 'day');
}

/** What its agent is told about it, whether it runs or thinks. */
export function lateLines(late: Late, now: number, tz?: string): readonly string[] {
  const often = (late.times ?? 1) > 1 ? `, and ${late.times! - 1} more time${late.times === 2 ? '' : 's'} since the last one` : '';
  return [
    `You are late: you meant to do this on ${atText(late.at, tz)}${often}. ${late.why === 'away' ? `${THE_COMPUTER.charAt(0).toUpperCase()}${THE_COMPUTER.slice(1)} was off or asleep then, so you couldn’t.` : 'Something held you back then (the user’s plan was nearly used up, a question of yours was open, or you were paused).'} You do it now, ${lateBy(now - late.at)} later, once for everything you missed.`,
    'So look at the whole time since then, not only at now. What you wanted to catch may be over: check whether it still matters, and leave out what the delay has made pointless. When it does matter that you are late (something happened in between, a moment has passed), say so in a few plain words, with when it was.',
  ];
}
