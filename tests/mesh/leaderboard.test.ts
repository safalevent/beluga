
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { boardFrame, parseBoardFrame } from '../../src/core/leaderboard/protocol.js';
import type { BoardDays } from '../../src/shared/leaderboard.js';
import { statDay } from '../../src/shared/stats.js';
import { type Crowd, crowd } from './helpers.js';

describe('the leaderboard frame', () => {
  it('takes day sums and nothing malformed', () => {
    const days: BoardDays = { '2026-11-09': [1200, 1, 3_600_000] };
    expect(parseBoardFrame(boardFrame(days, 5))).toEqual({ at: 5, days });
    expect(parseBoardFrame({ v: 2, at: 1, days })).toBeUndefined();
    expect(parseBoardFrame({ v: 1, at: 1, days: { 'not-a-day': [1, 1, 1] } })).toBeUndefined();
    expect(parseBoardFrame({ v: 1, at: 1, days: { '2026-11-09': [-1, 0, 0] } })).toBeUndefined();
    expect(parseBoardFrame({ v: 1, at: 1, days: { '2026-11-09': [1, 0] } })).toBeUndefined();
    const tokens = { '2026-11-09': 2_400_000 };
    expect(parseBoardFrame(boardFrame(days, 5, tokens))).toEqual({ at: 5, days, tokens });
    expect(parseBoardFrame({ v: 1, at: 1, days, tokens: { '2026-11-09': -1 } })).toBeUndefined();
    expect(parseBoardFrame({ v: 1, at: 1, days, tokens: { '2026-11-09': 1.5 } })).toBeUndefined();
    const dictation = { '2026-11-09': 720_000 };
    expect(parseBoardFrame(boardFrame(days, 5, tokens, dictation))).toEqual({ at: 5, days, tokens, dictation });
    expect(parseBoardFrame({ v: 1, at: 1, days, dictation: { '2026-11-09': 'hello' } })).toBeUndefined();
    const tooMany = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [statDay(new Date(2025, 0, 1 + i).getTime()), [1, 0, 0]]));
    expect(parseBoardFrame({ v: 1, at: 1, days: tooMany })).toBeUndefined();
  });

  it('an older Mac (days only) still reads a frame with tokens: the field is extra, the days are the same', () => {
    const days: BoardDays = { '2026-11-09': [1200, 1, 3_600_000] };
    const before = z.object({ v: z.literal(1), at: z.number(), days: z.record(z.string(), z.tuple([z.number(), z.number(), z.number()])) });
    expect(before.safeParse(boardFrame(days, 5, { '2026-11-09': 9 })).success).toBe(true);
  });
});

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(() => net?.close());
