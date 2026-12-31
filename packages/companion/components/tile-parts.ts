import { type Cell, formatCell } from '../lib/render';
import { color } from '../lib/theme';
import { COLUMN_TYPES, type ColumnType } from '../../../src/shared/view-spec';

/** The compares, in the chips' order, and how a pinned one says itself. */
export const COMPARES = [
  { key: 'previous', label: 'Previous', vs: 'vs the run before' },
  { key: 'day', label: 'Yesterday', vs: 'vs yesterday' },
  { key: 'week', label: 'Last week', vs: 'vs last week' },
  { key: 'month', label: 'Last month', vs: 'vs last month' },
] as const;
export type CompareKey = (typeof COMPARES)[number]['key'];
/** A compare the phone doesn't know reads as the run before. */
export const compareOf = (k: string | undefined): CompareKey => (COMPARES.find((c) => c.key === k)?.key ?? 'previous');

/** A change's color: mint for the good way, rose for the bad, quiet otherwise. */
export const toneInkOf = (tone: string | undefined): string => (tone === 'good' ? color.ok : tone === 'bad' ? color.error : color.text3);

const viewKind = (kind: string | undefined): ColumnType | undefined => COLUMN_TYPES.find((t) => t === kind);

/** A kept table's cell in words: by its column's kind when that is one a table shows as text (a date, a price), else as it is. */
export function cellWords(c: Cell, kind?: string): string {
  if (c === null) return '';
  const type = viewKind(kind);
  if (type) return formatCell(c, { type });
  return typeof c === 'boolean' ? (c ? 'yes' : 'no') : typeof c === 'number' ? c.toLocaleString() : c;
}
