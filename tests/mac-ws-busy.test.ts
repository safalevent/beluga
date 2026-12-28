import { describe, expect, it } from 'vitest';
import { isBusy, whileBusy } from '../packages/mac/src/lib/ws-busy-model.js';

/** "Working…" on a worktree's Create PR, merge and the like belongs to that worktree (packages/mac/src/lib/ws-busy-model.ts). */

const later = (): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } => {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('a worktree’s step under way', () => {
  it('runs once when pressed again while it runs', async () => {
    const pr = later();
    let calls = 0;
    const work = (): Promise<void> => {
      calls++;
      return pr.promise;
    };
    const first = whileBusy('a', work);
    await whileBusy('a', work);
    expect(calls).toBe(1);
    expect(isBusy('a')).toBe(true);
    pr.resolve();
    await first;
  });
});
