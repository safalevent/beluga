import { describe, expect, it } from 'vitest';
import { keepSameById } from '../packages/mac/src/lib/stable.js';
import { type Clock, throttle } from '../packages/mac/src/lib/throttle.js';

/** A clock the test moves by hand. */
function fakeClock(): Clock & { advance: (ms: number) => void } {
  let now = 0;
  let timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let next = 1;
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (id) => void (timers = timers.filter((t) => t.id !== id)),
    advance: (ms) => {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.fn();
      }
      now = end;
    },
  };
}

describe('stable picks (KLD-48)', () => {
  it('keepSameById keeps a step that reads the same, and takes one that changed', () => {
    const prev = [
      { id: 's1', status: 'done', label: 'Read a.ts' },
      { id: 's2', status: 'running', label: 'Ran npm test' },
    ];
    const next = keepSameById(prev, [
      { id: 's1', status: 'done', label: 'Read a.ts' },
      { id: 's2', status: 'done', label: 'Ran npm test' },
      { id: 's3', status: 'running', label: 'Read b.ts' },
    ]);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).not.toBe(prev[1]);
    expect(next[1]!.status).toBe('done');
    expect(next).toHaveLength(3);
  });
});

describe('throttle (the Dock badge, KLD-48)', () => {
  it('runs the first ask at once, and asks within the gap as one run at its end', () => {
    const clock = fakeClock();
    let runs = 0;
    const t = throttle(() => runs++, () => 1000, clock);
    t.request();
    expect(runs).toBe(1);
    for (let i = 0; i < 50; i++) {
      clock.advance(10);
      t.request();
    }
    expect(runs).toBe(1);
    clock.advance(1000);
    expect(runs).toBe(2);
    // Nothing asked since: nothing runs.
    clock.advance(5000);
    expect(runs).toBe(2);
  });
});
