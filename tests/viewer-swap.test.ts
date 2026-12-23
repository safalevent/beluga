import { describe, expect, it } from 'vitest';
import { fitScale, fitView, originalSize, panBy, swapView, transformOf, zoomAt } from '../packages/mac/src/components/zoom-model.js';

/** The viewer opens on a message's preview and swaps it for the original in place (BLG-1775). */
const frame = { w: 1440, h: 780 };
const full = { w: 2880, h: 1800 };

describe('a preview placed as its original will be', () => {
  it('takes the original’s size when it’s known, a photo’s turned as it shows', () => {
    expect(originalSize({ w: 1024, h: 640 }, full)).toEqual(full);
    // One side rounded to a pixel on a very tall picture.
    expect(originalSize({ w: 23, h: 1024 }, { w: 220, h: 10000 })).toEqual({ w: 220, h: 10000 });
    expect(originalSize({ w: 540, h: 720 }, { w: 4000, h: 3000 })).toEqual({ w: 3000, h: 4000 });
    // Another picture's size, or none: its own.
    expect(originalSize({ w: 720, h: 450 }, { w: 500, h: 500 })).toEqual({ w: 720, h: 450 });
    expect(originalSize({ w: 300, h: 200 }, undefined)).toEqual({ w: 300, h: 200 });
  });

  it('from an older computer (only known to be bigger), fits the same box as a screenshot does', () => {
    const guess = originalSize({ w: 720, h: 450 }, 'bigger');
    const box = (s: { w: number; h: number }): number => s.w * fitScale(s, frame, 24);
    expect(box(guess)).toBeCloseTo(box(full), 5);
  });
});

describe('the original in its preview’s place', () => {
  it('stays where it is and as big, zoomed and panned, even when the size was a guess', () => {
    const was = { w: 5760, h: 3600 };
    const view = panBy(zoomAt(fitView(was, frame, 24), 0.6, { x: 200, y: -90 }, was, frame, fitScale(was, frame, 24)), -40, 25, was, frame);
    const now = swapView(view, was, full, frame);
    expect(full.w * now.scale).toBeCloseTo(was.w * view.scale, 6);
    expect([now.x, now.y]).toEqual([view.x, view.y]);
    expect(transformOf(now, full, now.scale)).toBe(transformOf(view, was, view.scale));
    expect(swapView(view, was, was, frame)).toEqual(view);
  });
});
