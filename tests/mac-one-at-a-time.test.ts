import { describe, expect, it, vi } from 'vitest';
import { oneAtATime } from '../packages/mac/src/lib/one-at-a-time.js';

/** BLG-942: a poll whose answer is slow waits for it, instead of asking again and again behind it. */
describe('a look one at a time', () => {
  it('skips beats while its last look is on its way, and asks again once it came back or failed', async () => {
    const answers: Array<{ ok: () => void; fail: () => void }> = [];
    let asked = 0;
    const look = oneAtATime(() => {
      asked += 1;
      return new Promise<void>((ok, fail) => answers.push({ ok, fail: () => fail(new Error('no')) }));
    });

    look();
    look();
    look();
    expect(asked).toBe(1);

    answers[0]!.ok();
    await Promise.resolve();
    look();
    expect(asked).toBe(2);

    // A failed look frees the next one too (and isn't left as an unhandled rejection).
    answers[1]!.fail();
    await new Promise((r) => setTimeout(r, 0));
    look();
    expect(asked).toBe(3);
  });

  it('a beat that didn’t ask (the window can’t be seen) doesn’t hold the next one', () => {
    let shown = false;
    let asked = 0;
    const look = oneAtATime(() => {
      if (!shown) return;
      asked += 1;
      return new Promise(() => undefined);
    });
    look();
    shown = true;
    look();
    expect(asked).toBe(1);
  });
});

/** BLG-1322: the Scratch tab's 1.2 s poll against a daemon that stalls for 12 s. */
describe('a poll against a stalled daemon', () => {
  it('never has more than one call open, and asks again on the beat after the answer', async () => {
    vi.useFakeTimers();
    try {
      let open = 0;
      let most = 0;
      let calls = 0;
      // The daemon answers each call 12 s after it was asked.
      const daemon = (): Promise<void> => {
        calls += 1;
        open += 1;
        most = Math.max(most, open);
        return new Promise<void>((ok) => setTimeout(() => ((open -= 1), ok()), 12_000));
      };
      const timer = setInterval(oneAtATime(daemon), 1200);
      await vi.advanceTimersByTimeAsync(30_000);
      clearInterval(timer);
      expect(most).toBe(1);
      // Without the guard: 25 calls in 30 s. With it: one per answer (asked at 1.2 s, 14.4 s and 27.6 s).
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
