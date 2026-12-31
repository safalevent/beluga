/** `text` in at most `max` characters: cut after a whole sentence when one ends late enough, else after a word, with "…". */
export function cutShort(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const ends = [...head.matchAll(/[.!?](?=\s)/g)].map((m) => m.index + 1);
  const last = ends.at(-1) ?? 0;
  return last >= max / 2 ? head.slice(0, last) : `${head.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}
