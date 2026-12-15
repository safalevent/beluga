import { describe, expect, it } from 'vitest';
import { FRESH_MS, shouldWriteIn } from '../packages/mac/src/chat/write-in-model.js';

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
});
