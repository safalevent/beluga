import { color } from '../lib/theme';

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
