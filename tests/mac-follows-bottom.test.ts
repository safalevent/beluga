import { describe, expect, it } from 'vitest';
import { followsBottom } from '../packages/mac/src/chat/scroll-anchor.js';

const at = (top: number, height = 5000, client = 600) => ({ top, height, client });

describe('followsBottom', () => {
  it('lets go when you drag the scrollbar up, which sends no wheel or key', () => {
    expect(followsBottom(true, at(4400), at(4300), false)).toBe(false);
  });

  it('keeps following when the list moved because its size changed, unless you scrolled', () => {
    expect(followsBottom(true, at(4400), at(4300, 5200), false)).toBe(true);
    expect(followsBottom(true, at(4400), at(4182, 5000, 382), false)).toBe(true);
    expect(followsBottom(true, at(4400), at(4300, 5200), true)).toBe(false);
  });

  it('follows again once back at the bottom, and never by itself', () => {
    expect(followsBottom(false, at(4000), at(4390), true)).toBe(true);
    expect(followsBottom(false, at(4000), at(4000, 5200), false)).toBe(false);
  });
});
