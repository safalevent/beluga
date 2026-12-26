import { describe, expect, it } from 'vitest';
import { nearestTo, seaBars, seaShape, thinned } from '../src/shared/sea-chart.js';

/** A number's history as water (docs/sentinel-bots.md, Widgets). */
const box = { width: 200, height: 80, top: 20, floor: 16, right: 40 };

describe('the sea a number makes', () => {
  it('higher is higher, all of it in its box, and the newest is where the whale floats', () => {
    const s = seaShape([1, 5, 3], box);
    expect(s.at.map((p) => p.y)).toEqual([64, 20, 42]);
    expect(s.last).toMatchObject({ x: 160, i: 2 });
    expect([s.high.i, s.low.i]).toEqual([1, 0]);
    // It falls, so it lies nose down.
    expect(s.tilt).toBeGreaterThan(0);
  });

  it('one value, none, or always the same: calm water, nothing broken', () => {
    for (const v of [[], [4], [2, 2, 2]]) {
      const s = seaShape(v, box);
      expect(s.fill).not.toMatch(/NaN|Infinity/);
      expect(s.last.y).toBeCloseTo(20 + 44 * 0.55);
      expect(s.tilt).toBe(0);
    }
  });

  it('many values are thinned, and keep the ends, the highest and the lowest', () => {
    const many = Array.from({ length: 400 }, (_, i) => (i === 123 ? 99 : i === 301 ? -9 : i % 7));
    const kept = thinned(many);
    expect(kept.length).toBeLessThanOrEqual(50);
    expect(kept).toEqual(expect.arrayContaining([0, 123, 301, 399]));
  });

  it('bars stand on the water, and the nearest value is found', () => {
    const bars = seaBars([1, 2, 4], box);
    expect(bars.map((b) => b.y + b.height)).toEqual([64, 64, 64]);
    expect(bars[2]!.height).toBe(44);
    expect(nearestTo(seaShape([1, 2, 3], box).at, 90).i).toBe(1);
  });
});
