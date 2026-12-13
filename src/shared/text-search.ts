/**
 * Words and BM25 math shared by every search in Beluga: tools (`beluga_find`) and chats (`rankChats`).
 * Plain code with no dependency.
 */

/** A word in a text, lowercase, with where it is in the text. */
export interface Token {
  readonly word: string;
  readonly start: number;
  readonly end: number;
}

/** BM25 term saturation: a word said 10 times counts about twice as much as a word said once. */
export const K1 = 1.2;
/** BM25 length normalisation: a long document needs more mentions for the same score. */
export const B = 0.75;
const STOP = new Set('a an the of to in on for and or is it its this that with by from as at be your you my me i what which who how do does can'.split(' '));
const WORD = /[\p{L}\p{N}]+/gu;
/** Suffixes that make one word family (notify, notified, notification → notific), longest first. */
const SUFFIXES: readonly (readonly [string, string])[] = [
  ['ification', 'ific'],
  ['ifying', 'ific'],
  ['ified', 'ific'],
  ['ify', 'ific'],
  ['ation', 'ate'],
  ['ating', 'ate'],
  ['ated', 'ate'],
  ['ing', ''],
  ['ed', ''],
];

/** Lowercase words, without stop words, with a light plural fold (tasks → task, entries → entry). */
export function searchWords(text: string): string[] {
  return tokens(text).map((t) => foldPlural(t.word));
}

/** Every word of a text that is not a stop word, with its position. */
export function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    const word = m[0].toLowerCase();
    if (!STOP.has(word)) out.push({ word, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** tasks → task, entries → entry; class stays class. */
export function foldPlural(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  return word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;
}

/** The root a word family shares: notifications, notify and notified all give "notific"; phones gives "phon". */
export function stem(word: string): string {
  let w = foldPlural(word);
  for (const [suffix, replacement] of SUFFIXES) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
      w = w.slice(0, -suffix.length) + replacement;
      break;
    }
  }
  return w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w;
}

/** How rare a word is among `total` documents when `holders` of them have it (BM25 idf, never negative). */
export function idf(holders: number, total: number): number {
  return Math.log(1 + (total - holders + 0.5) / (holders + 0.5));
}

/** One word's BM25 score in a document: `f` mentions, in a document `length` words long where the average is `average`. */
export function bm25Term(f: number, wordIdf: number, length: number, average: number): number {
  return f ? (wordIdf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * length) / Math.max(average, 1))) : 0;
}

/** Scripts written with no spaces between words: a run of them is one token, so a word is found inside it. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

/** Whether a query word is long enough to search messages for: 2 characters of Chinese or Japanese, 3 letters otherwise. */
export function isSearchWord(word: string): boolean {
  return word.length >= (NO_SPACES.test(word) ? 2 : 3);
}

/** Whether a query word is long enough to look for inside other words: 2 characters of Chinese or Japanese, 4 letters otherwise ("fix" is in too many words). */
export function findsInside(word: string): boolean {
  return word.length >= (NO_SPACES.test(word) ? 2 : 4);
}

/** True when `a` and `b` differ by at most one letter added, removed, changed or swapped with its neighbour. */
export function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
