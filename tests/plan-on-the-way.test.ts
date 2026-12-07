import { describe, expect, it } from 'vitest';
import { planWaits } from '../packages/mac/src/chat/plan-on-the-way.js';

describe('plan on the way (Advanced Planning stays shown after send)', () => {
  it('waits for a plan from the moment it is sent', () => {
    const w = planWaits(1000);
    expect(w.waiting('ws:a', 0)).toBe(false);
    w.expect('ws:a', 0);
    expect(w.waiting('ws:a', 10)).toBe(true);
    expect(w.waiting('ws:b', 10)).toBe(false);
  });

  it('stops waiting once the plan arrives, the send fails or another mode is picked', () => {
    const w = planWaits(1000);
    w.expect('ws:a', 0);
    w.settle('ws:a');
    expect(w.waiting('ws:a', 10)).toBe(false);
    w.settle('ws:never');
  });

  it('gives up after a while, so a plan that never comes does not hold the box', () => {
    const w = planWaits(1000);
    w.expect('ws:a', 0);
    expect(w.waiting('ws:a', 999)).toBe(true);
    expect(w.waiting('ws:a', 1000)).toBe(false);
  });
});
