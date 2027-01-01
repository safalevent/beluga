import { z } from 'zod';
import { BOARD_DAYS, type BoardDays, type BoardDictation, type BoardTokens } from '../../shared/leaderboard.js';

/**
 * What a friend's Mac sends for the leaderboard (BLG-904), inside a `stats` link frame: its day
 * sums, nothing else. Checked here before anything is kept; a frame that doesn't fit is dropped whole.
 */

export const BOARD_PROTO = 1;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const count = (max: number) => z.number().int().min(0).max(max);
/** A day of a few hundred agents in parallel. Generous: a day that doesn't fit drops the whole frame. */
const MAX_DAY_MS = 1_000 * 86_400_000;
/** More than anyone types or merges in a day, and a day of a few hundred agents in parallel. */
const DayTuple = z.tuple([count(100_000_000), count(10_000), count(MAX_DAY_MS)]);

/** Far more tokens than a day of a few hundred agents spends, cache reads included. */
const MAX_TOKENS = 10_000_000_000_000;
const DayRecord = <T extends z.ZodTypeAny>(value: T) =>
  z.record(z.string().regex(DAY_KEY), value).refine((d) => Object.keys(d).length <= BOARD_DAYS + 7, 'Too many days');

export const BoardFrame = z.object({
  v: z.literal(BOARD_PROTO),
  /** When they were counted (the sender's clock). */
  at: z.number().int().min(0),
  days: DayRecord(DayTuple),
  /** Tokens spent a day (BLG-1257). Optional and beside `days`: Macs before it leave it out, and drop it when it comes. */
  tokens: DayRecord(count(MAX_TOKENS)).optional(),
  /** How long they dictated a day (ms), never what was said. Optional like `tokens`: an older Beluga leaves it out, and drops it when it comes. */
  dictation: DayRecord(count(MAX_DAY_MS)).optional(),
});
export type BoardFrame = z.infer<typeof BoardFrame>;

/** A frame as it came, or undefined when it doesn't fit. */
export function parseBoardFrame(raw: unknown): { readonly at: number; readonly days: BoardDays; readonly tokens?: BoardTokens; readonly dictation?: BoardDictation } | undefined {
  const parsed = BoardFrame.safeParse(raw);
  if (!parsed.success) return undefined;
  const { at, days, tokens, dictation } = parsed.data;
  return { at, days, ...(tokens ? { tokens } : {}), ...(dictation ? { dictation } : {}) };
}

export const boardFrame = (days: BoardDays, at: number, tokens?: BoardTokens, dictation?: BoardDictation): BoardFrame => ({ v: BOARD_PROTO, at, days: days as BoardFrame['days'], ...(tokens ? { tokens } : {}), ...(dictation ? { dictation } : {}) });
