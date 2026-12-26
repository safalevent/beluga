/**
 * What a new sentinel hears in your words while you type (docs/sentinel-bots.md): the part that says
 * when it starts, given back as you said it. Not a guess at a schedule: its agent works that out, and
 * its chat shows it before anything runs.
 */
export interface Heard {
  /** By the clock, or by something that happens. */
  readonly by: 'time' | 'event';
  /** Your own words: "Every weekday at 8", "When a PDF lands in Downloads". */
  readonly words: string;
}

const TIME = String.raw`(?:every|each|daily|weekly|monthly|hourly|tomorrow|tonight|in \d+ (?:minutes?|hours?|days?)|(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)days?|at \d{1,2}(?::\d\d)?)\b`;
const EVENT = String.raw`(?:when(?:ever)?|as soon as|the moment|once|if|each time|every time)\b`;
/** A clause ends at a comma, a full stop, or where what to do begins. */
const REST = String.raw`[^,.;:!?\n]{0,70}?(?=[,;!?\n]|\.(?:\s|$)|\s(?:tell me|let me know|then|and (?:tell|let|write|keep|show|open|send))\b|:\s|$)`;
const EVENT_AT = new RegExp(`(?:^|[\\s,])(${EVENT}\\s\\S${REST})`, 'i');
const TIME_AT = new RegExp(`(?:^|[\\s,])(${TIME}(?::\\d\\d)?${REST.replace('[^,.;:!?', '[^,.;!?')})`, 'i');

/** The project your words name ("in bob-api"), the longest name first: "api" is not heard in "bob-api". */
export function namedProject<P extends { readonly name: string }>(text: string, projects: readonly P[]): P | undefined {
  const says = (name: string): boolean => name.length > 2 && new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text);
  return [...projects].sort((a, b) => b.name.length - a.name.length).find((p) => says(p.name));
}

export function heard(text: string): Heard | undefined {
  const words = text.replace(/\s+/g, ' ').trim();
  const event = EVENT_AT.exec(words);
  const time = TIME_AT.exec(words);
  // Whichever comes first is what starts it ("every Friday, tell me when…").
  const first = event && (!time || event.index <= time.index) ? ({ by: 'event', said: event[1]! } as const) : time ? ({ by: 'time', said: time[1]! } as const) : undefined;
  const said = first?.said.trim();
  if (!first || !said || said.split(' ').length < 2) return said && first?.by === 'time' ? { by: 'time', words: cap(said) } : undefined;
  return { by: first.by, words: cap(said) };
}
const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
