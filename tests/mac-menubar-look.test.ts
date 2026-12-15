import { describe, expect, it } from 'vitest';
import { DEFAULT_MENU_BAR, MENU_BAR_PRESETS, menuBarLookOf, menuBarPresetOf, spoutStep, trayTitle } from '../packages/mac/src/menubar/menubar-look.js';
import { frameCount, spoutFrames, spoutSvg } from '../packages/mac/src/menubar/spout.js';

const counts = { new: 3, waiting: 1, working: 2, room: 4, friends: 0 };

describe('the menu-bar number (BLG-280)', () => {
  it('counts what you picked, in words if you like, and hides at zero', () => {
    expect(trayTitle({ count: 'new', words: false }, counts)).toBe('3');
    expect(trayTitle({ count: 'room', words: true }, counts)).toBe('4 here');
    expect(trayTitle({ count: 'working', words: true }, counts)).toBe('2 working');
    expect(trayTitle({ count: 'friends', words: true }, counts)).toBe('');
    expect(trayTitle({ count: 'none', words: true }, counts)).toBe('');
  });

  it('keeps saved settings whole and names their preset', () => {
    expect(menuBarLookOf(undefined)).toEqual(DEFAULT_MENU_BAR);
    expect(menuBarLookOf({ count: 'bogus', splash: 'big', speed: Number.NaN })).toEqual(DEFAULT_MENU_BAR);
    for (const p of MENU_BAR_PRESETS) expect(menuBarPresetOf(p.look)).toBe(p.id);
    expect(menuBarLookOf({ ...DEFAULT_MENU_BAR, splash: 0.9 }).preset).toBe('custom');
  });

  it('spouts once as a Claude finishes, on and off while one works', () => {
    expect(spoutStep('done', undefined, 0)).toBeUndefined();
    expect(spoutStep('done', 2, 1)).toBe('once');
    expect(spoutStep('done', 1, 2)).toBeUndefined();
    expect(spoutStep('working', 0, 1)).toBe('repeat');
    expect(spoutStep('working', 1, 0)).toBe('stop');
    expect(spoutStep('off', 2, 0)).toBeUndefined();
  });
});

describe('the spout', () => {
  it('starts and ends at rest, so it never jumps', () => {
    for (const look of [{ splash: 0, speed: 1 }, { splash: 1, speed: 0 }]) {
      const frames = spoutFrames(look);
      expect(frames).toHaveLength(frameCount(look));
      expect(frames[0]).toBe(spoutSvg(0, look));
      expect(frames.at(-1)).toBe(spoutSvg(0, look));
    }
  });
});
