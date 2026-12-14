import { describe, expect, it } from 'vitest';
import { FRESH_MS, MAX_MS, WORD_MS, bubbleGrowth, shouldWriteIn, stepMs, writeInMs } from '../packages/mac/src/chat/write-in-model.js';

// BLG-1309: a message a button sends writes in, instead of popping up.
const now = 1_000_000;
const fresh = { id: 'm1', ts: now - 200, now, claimed: false, seen: new Set<string>() };

describe('a message a button sent writes in', () => {
  it('writes in a message that just came', () => {
    expect(shouldWriteIn(fresh)).toBe(true);
  });
  it('leaves a typed message to its flight', () => {
    expect(shouldWriteIn({ ...fresh, claimed: true })).toBe(false);
  });
  it('never replays: not for a row that mounts again, nor an old message', () => {
    expect(shouldWriteIn({ ...fresh, seen: new Set(['m1']) })).toBe(false);
    expect(shouldWriteIn({ ...fresh, ts: now - FRESH_MS - 1 })).toBe(false);
  });
  it('writes word after word, quicker for a longer message, never long', () => {
    expect(writeInMs(1)).toBe(WORD_MS);
    expect(stepMs(40)).toBeLessThan(stepMs(5));
    expect(writeInMs(5)).toBeLessThan(writeInMs(40));
    expect(writeInMs(5000)).toBeLessThanOrEqual(MAX_MS);
  });
});

describe('the bubble grows with its words', () => {
  const size = { width: 400, height: 80 };
  const pad = { right: 13, bottom: 8 };
  const lines = [
    { firstRight: 60, bottom: 30, lastAt: 100 },
    { firstRight: 50, bottom: 52, lastAt: 200 },
    { firstRight: 40, bottom: 72, lastAt: 300 },
  ];
  const steps = bubbleGrowth(size, pad, lines, writeInMs(30));

  it('starts as wide as its first word and one line tall', () => {
    expect(steps[0]).toEqual({ offset: 0, right: 400 - 60 - 13, bottom: 80 - 30 - 8 });
  });
  it('only ever grows, in order, and ends whole', () => {
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i]!.offset).toBeGreaterThanOrEqual(steps[i - 1]!.offset);
      expect(steps[i]!.bottom).toBeLessThanOrEqual(steps[i - 1]!.bottom);
      expect(steps[i]!.right).toBeLessThanOrEqual(steps[i - 1]!.right);
    }
    expect(steps.at(-1)).toEqual({ offset: 1, right: 0, bottom: 0 });
  });
  it('with nothing to write, it is whole from the start', () => {
    expect(bubbleGrowth(size, pad, [], 300)[0]).toEqual({ offset: 0, right: 0, bottom: 0 });
  });
});
