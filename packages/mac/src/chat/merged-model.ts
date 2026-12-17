// Relative paths (not @beluga/…) so the unit tests at the repo root can load this model too.
import type { LogItem, MergedMark, ShippedMark } from '../../../../src/core/store.js';

/** The chat's merge lines: a merge as it happened, and Continue After Merge's divider (see ShippedDivider.tsx). */
export type ShippedItem = Extract<LogItem, { type: 'system' }> & { readonly shipped: ShippedMark };

export const isShippedItem = (l: LogItem): l is ShippedItem => l.type === 'system' && Boolean((l as { shipped?: ShippedMark }).shipped);

export type MergedItem = Extract<LogItem, { type: 'system' }> & { readonly merged: MergedMark };

export const isMergedItem = (l: LogItem): l is MergedItem => l.type === 'system' && Boolean((l as { merged?: MergedMark }).merged);

/**
 * A conversation's items without a merged line that Continue After Merge's divider for the same PR
 * follows straight away: that one says the same and more, so one line is drawn, not two.
 */
export function withoutDoubleMerge<T extends LogItem>(items: readonly T[]): readonly T[] {
  const doubled = items.filter((l, i) => {
    const next: LogItem | undefined = items[i + 1];
    return isMergedItem(l) && l.merged.number !== undefined && next !== undefined && isShippedItem(next) && next.shipped.number === l.merged.number;
  });
  return withMergesFolded(doubled.length ? items.filter((l) => !doubled.includes(l)) : items);
}

/** "a", "a and b", "a, b and c". */
const joinInto = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** One mark for a run of merges: every place it went, and the PR one of them was through. */
function foldMarks(marks: readonly MergedMark[]): MergedMark {
  const pr = marks.find((m) => m.number !== undefined) ?? marks[0]!;
  return { ...pr, into: joinInto([...new Set(marks.map((m) => m.into))]) };
}

/**
 * Merged lines that come one right after another (into the main folder, then into origin/main) are
 * one line: "Above was merged into the main folder and origin/main". It keeps the first line's id.
 */
export function withMergesFolded<T extends LogItem>(items: readonly T[]): readonly T[] {
  if (!items.some((l, i) => isMergedItem(l) && i + 1 < items.length && isMergedItem(items[i + 1]!))) return items;
  const out: T[] = [];
  let run: MergedItem[] = [];
  const flush = () => {
    if (!run.length) return;
    const first = run[0]!;
    if (run.length === 1) out.push(first as unknown as T);
    else {
      const merged = foldMarks(run.map((l) => l.merged));
      out.push({ ...first, merged, text: `Above was merged into ${merged.into}.` } as unknown as T);
    }
    run = [];
  };
  for (const l of items) {
    if (isMergedItem(l)) run = [...run, l];
    else {
      flush();
      out.push(l);
    }
  }
  flush();
  return out;
}
