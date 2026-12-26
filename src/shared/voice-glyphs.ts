/**
 * Words arriving letter by letter, while what was heard still changes (a comma added, a word
 * corrected, the first words found later): each letter keeps who it is, so only the new ones appear
 * and the others stay. No imports, runs anywhere.
 */

export interface Glyph {
  readonly id: number;
  readonly text: string;
}

/** Scripts whose letters join or stack: taken a word at a time, or they'd fall apart. */
const JOINED = /[\u0590-\u109f\u1780-\u17ff]/;

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

/** The text's pieces: letters as you see them (an accent stays on its letter), or words where letters join. */
export function piecesOf(text: string): string[] {
  if (JOINED.test(text)) return text.split(/(\s+)/).filter(Boolean);
  return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}

/** Letters that still move: a long text's beginning is drawn as plain text. Its start moves on in steps, so what's before it seldom changes. */
const MOVING = 600;
const STEP = 300;
/** Where the moving end of a text starts (at a word). `held`: where it started before, to go on from there, so a long end that comes all at once still moves. */
export function movingFrom(text: string, held = Infinity): number {
  if (text.length <= MOVING + STEP) return 0;
  const at = Math.min(held, Math.floor((text.length - MOVING) / STEP) * STEP);
  if (at <= 0) return 0;
  const space = text.indexOf(' ', at);
  return space < 0 ? 0 : space;
}

/** Shorter runs than this are the same by chance ("the" in two places). */
const RUN = 4;

/** Which letter of `before` each of `now` is (-1: a new one), between these ends: the longest run both have, then what's on each side of it. */
function match(before: readonly Glyph[], now: readonly string[], b0: number, b1: number, n0: number, n1: number, out: number[]): void {
  while (b0 < b1 && n0 < n1 && before[b0]!.text === now[n0]) out[n0++] = b0++;
  while (b0 < b1 && n0 < n1 && before[b1 - 1]!.text === now[n1 - 1]) out[--n1] = --b1;
  if (b1 - b0 < RUN || n1 - n0 < RUN) return;
  let best = 0;
  let bEnd = 0;
  let nEnd = 0;
  let row = new Uint16Array(n1 - n0 + 1);
  for (let b = b0; b < b1; b++) {
    const next = new Uint16Array(n1 - n0 + 1);
    for (let n = n0; n < n1; n++) {
      if (before[b]!.text !== now[n]) continue;
      const run = (next[n - n0 + 1] = row[n - n0]! + 1);
      if (run > best) [best, bEnd, nEnd] = [run, b + 1, n + 1];
    }
    row = next;
  }
  if (best < RUN) return;
  match(before, now, b0, bEnd, n0, nEnd, out);
  match(before, now, bEnd, b1, nEnd, n1, out);
}

/** The new text, with every letter that stayed kept, wherever it changed (at both ends at once too). `nextId` gives the new ones theirs. */
export function regraph(before: readonly Glyph[], text: string, nextId: () => number): Glyph[] {
  const now = piecesOf(text);
  const from = now.map(() => -1);
  match(before, now, 0, before.length, 0, now.length, from);
  return now.map((t, i) => (from[i]! >= 0 ? before[from[i]!]! : { id: nextId(), text: t }));
}

/**
 * How many letters show after `dt` ms: a calm pace, quicker the more there are to come, so they're
 * never far behind your voice. `quick`: you're done speaking, so the rest runs in.
 */
export function typed(shown: number, total: number, dt: number, quick = false): number {
  if (shown >= total) return total;
  return Math.min(total, shown + (dt / 1000) * (quick ? Math.max(70, (total - shown) / 0.16) : Math.max(26, (total - shown) / 0.4)));
}
