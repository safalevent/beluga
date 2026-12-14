import { segments } from '@beluga/core/search.js';
import type { SearchRange } from '@beluga/core/work-store.js';

/** A text with the search's matched words marked: every word of the query, wherever it is. */
export function Marked({ text, ranges }: { text: string; ranges: readonly SearchRange[] }) {
  return (
    <>
      {segments(text, ranges).map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text))}
    </>
  );
}

/** A hit's place ("api › add-auth"), with the words its title matched marked. */
export function MarkedPlace({ place, title, ranges }: { place: string; title?: string; ranges: readonly SearchRange[] }) {
  const at = title && ranges.length ? place.lastIndexOf(title) : -1;
  return <Marked text={place} ranges={at < 0 ? [] : ranges.map(([a, b]) => [a + at, b + at] as const)} />;
}
