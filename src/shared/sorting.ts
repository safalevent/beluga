import { z } from 'zod';
import { ARCHIVE_SETTLED_DAYS_MAX, SETTLE_IDLE_DAYS_MAX } from './settings-schema.js';

/**
 * How one person sorts their chats (Settings › Sidebar categories): whether they do, and what settles
 * or archives by itself. On a factory each member's app says theirs, and it rules their own chats only.
 * Browser-safe: data only.
 */
export const Sorting = z
  .object({
    chatCategories: z.boolean(),
    settleOnMerge: z.boolean(),
    settleIdleDays: z.number().int().min(0).max(SETTLE_IDLE_DAYS_MAX),
    archiveSettledDays: z.number().int().min(0).max(ARCHIVE_SETTLED_DAYS_MAX),
  })
  .strict();
export type Sorting = z.infer<typeof Sorting>;

/** Nothing sorted, nothing by itself. */
export const NO_SORTING: Sorting = { chatCategories: false, settleOnMerge: false, settleIdleDays: 0, archiveSettledDays: 0 };

/** Only the sorting of someone's settings. */
export const sortingOf = (p: Sorting): Sorting => ({ chatCategories: p.chatCategories, settleOnMerge: p.settleOnMerge, settleIdleDays: p.settleIdleDays, archiveSettledDays: p.archiveSettledDays });
