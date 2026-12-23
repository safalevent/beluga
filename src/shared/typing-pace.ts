import { type StatsSnapshot, totalsOf } from './stats.js';

/**
 * Typing against speaking, from your stats: how fast you type, about how much you typed by hand, and the
 * time dictating it would have saved. Sums only, runs anywhere.
 */

/** People speak at about this many words a minute, and an average typist types this many. */
export const SPEAK_WPM = 130;
export const AVERAGE_WPM = 40;
/** A word, as typing speed counts it: five characters. */
const WORD = 5;
/** Your speed is yours after this much typing. */
const KNOWN_AFTER_MS = 60_000;
const MIN = 60_000;

export interface Pace {
  /** Words a minute: yours, or (not `known` yet) an average typist's. */
  readonly wpm: number;
  readonly known: boolean;
  /** How far getting to know it is (0 to 1). */
  readonly learnt: number;
  /** About how many words you typed by hand into prompts: not pasted, not spoken. */
  readonly words: number;
  /** Your usual prompt, in words. */
  readonly perPrompt: number;
  /** What dictating those words would have saved (ms), and what dictation saved you already. */
  readonly couldSave: number;
  readonly saved: number;
}

/** `from`: a day key ('' : all time). Your speed comes from those days when they have enough, else from all of them. */
export function paceOf(stats: StatsSnapshot, from: string): Pace {
  const all = totalsOf(stats, '');
  const t = totalsOf(stats, from);
  const its = t.typingMs >= KNOWN_AFTER_MS ? t : all;
  const known = its.typingMs >= KNOWN_AFTER_MS && its.typed > 0;
  const wpm = known ? Math.max(1, Math.round(its.typed / WORD / (its.typingMs / MIN))) : AVERAGE_WPM;
  const spoken = (t.dictationMs / MIN) * SPEAK_WPM;
  // Day by day, so a day of pasting doesn't take away what you typed on another.
  let chars = 0;
  for (const [key, day] of Object.entries(stats.days)) {
    if (key < from) continue;
    let sent = 0;
    let other = 0;
    for (const agents of Object.values(day)) {
      for (const c of Object.values(agents)) {
        sent += c.chars ?? 0;
        other += (c.pasted ?? 0) + ((c.dictationMs ?? 0) / MIN) * SPEAK_WPM * WORD;
      }
    }
    chars += Math.max(0, sent - other);
  }
  const words = Math.round(chars / WORD);
  const typing = (n: number): number => (n / wpm) * MIN;
  return {
    wpm,
    known,
    learnt: Math.min(1, all.typingMs / KNOWN_AFTER_MS),
    words,
    perPrompt: t.prompts ? Math.max(1, Math.round(t.chars / WORD / t.prompts)) : 0,
    couldSave: Math.max(0, typing(words) - (words / SPEAK_WPM) * MIN),
    saved: Math.max(0, typing(spoken) - t.dictationMs),
  };
}
