import { type SchedulePreset, once, presetTrigger } from './schedule-model.js';
import { type SpokenTime, heldPhrase, mayStartWithTime, phraseBefore, spokenTime } from './schedule-words.js';

/**
 * Which time words at the start of a schedule's message are its When (BLG-1267). Only in a
 * schedule, and only at the start: the Space typed right after a time ("in 10 minutes ") makes it the
 * When at once (a chip, no question). A Space after more of the same time grows it ("tomorrow" →
 * "tomorrow at 5pm"). Esc gives the words back and the When is the preset again; those words then
 * stay words while you type, until a Space right after them. A preset picked does the same as esc.
 * Pure: tests/mac-schedule-detect.test.ts.
 */

export interface TimeDetect {
  /** The time words that are the When now (a chip). */
  readonly held?: string;
  /** The time words given back with esc or a preset: words, not read again as you type on. */
  readonly declined?: string;
}

/** One change of the box's words: what they were, what they are, and the caret after the change. */
export interface Typing {
  readonly before: string;
  readonly text: string;
  readonly caret: number;
  /** The box is a schedule: an ordinary message never has its words read. */
  readonly scheduling: boolean;
  readonly now: number;
}

export const NO_TIME: TimeDetect = {};

/** The words changed: a Space right after a time at the start makes it the When. */
export function typed(detect: TimeDetect, { before, text, caret, scheduling, now }: Typing): TimeDetect {
  if (!scheduling) return NO_TIME;
  const held = detect.held && heldPhrase(text, detect.held, now) ? detect.held : undefined;
  const declined = detect.declined && text.trimStart().startsWith(detect.declined) ? detect.declined : undefined;
  const kept: TimeDetect = { ...(held ? { held } : {}), ...(declined ? { declined } : {}) };
  if (!spaceTyped(before, text, caret)) return kept;
  const phrase = phraseBefore(text, caret - 1, now);
  if (!phrase || phrase === held) return kept;
  // Words given back stay words, also inside a longer time ("tomorrow", esc, "at 5pm "): only a Space right after them reads them again.
  if (declined && phrase !== declined && phrase.startsWith(declined)) return kept;
  return { held: phrase };
}

/**
 * An ordinary message that starts with a time and goes on ("in 10 minutes check the build"): the time
 * to offer as a schedule (BLG-1376). Only offered, never taken: Enter still sends now. None once you
 * said no to that phrase (`declined`), or while the time is all there is.
 */
export function offerTime(text: string, now: number, declined?: string): SpokenTime | undefined {
  if (!mayStartWithTime(text)) return undefined;
  const said = spokenTime(text, now);
  if (!said || !said.message.trim() || said.phrase === declined) return undefined;
  return said;
}

/** Esc: gives the time words back (the box stays a schedule), or with none, leaves the schedule. */
export function escape(detect: TimeDetect): { readonly detect: TimeDetect; readonly leave: boolean } {
  return detect.held ? { detect: { declined: detect.held }, leave: false } : { detect: NO_TIME, leave: true };
}

/** A preset picked from the When chip wins over the time words: they're words again, as after esc. */
export const pickPreset = (detect: TimeDetect): TimeDetect => (detect.held ? { declined: detect.held } : detect);

/** The time the held words say in `text`, where they are and the message after them. */
export const heldTime = (detect: TimeDetect, text: string, now: number): SpokenTime | undefined => (detect.held ? heldPhrase(text, detect.held, now) : undefined);

/** When `text` sends and the message it sends: the held time, or else the preset. */
export function scheduleWhen(detect: TimeDetect, text: string, preset: SchedulePreset, now: number): { readonly trigger: ReturnType<typeof presetTrigger>; readonly message: string; readonly said?: SpokenTime } {
  const said = heldTime(detect, text, now);
  return said ? { trigger: once(said.at), message: said.message, said } : { trigger: presetTrigger(preset, now), message: text };
}

/** One Space typed at the caret, nothing else changed. */
const spaceTyped = (before: string, text: string, caret: number): boolean =>
  text.length === before.length + 1 && text[caret - 1] === ' ' && text.slice(0, caret - 1) + text.slice(caret) === before;
