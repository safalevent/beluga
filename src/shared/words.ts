/** Scripts written without spaces between their words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD = /[\p{L}\p{N}]/u;

/**
 * Whether a text has at least `count` words. What's between spaces is one word ("src/core/store.ts",
 * "don't"), except in a script that puts none between its words: there a sentence counts as its own words.
 */
export function hasWords(text: string, count: number): boolean {
  let found = 0;
  for (const [part] of text.matchAll(/\S+/g)) {
    if (!WORD.test(part)) continue;
    found += UNSPACED.test(part) ? wordsWithin(part) : 1;
    if (found >= count) return true;
  }
  return false;
}

const wordsWithin = (part: string): number => [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(part)].filter((s) => s.isWordLike).length;
