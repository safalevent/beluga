import { describe, expect, it } from 'vitest';
import { PREFS_KEY, resumeAt, saveMark, savePlace, shouldShow } from '../packages/mac/src/onboarding/onboarding-model.js';
import { TOUR_SENTINELS } from '../packages/mac/src/onboarding/sentinel-tour.js';
import { triggerAvailable } from '../src/core/sentinel/model.js';

/** The Mac app's first-run welcome (packages/mac/src/onboarding): when it shows, and how it steps. */

const memory = (seed: Record<string, string> = {}) => {
  const data = new Map(Object.entries(seed));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
};

describe('when the welcome shows', () => {
  it('shows on a fresh install', () => {
    expect(shouldShow(memory())).toBe(true);
  });

  it('never shows to someone who used Beluga before it existed', () => {
    expect(shouldShow(memory({ [PREFS_KEY]: '{}' }))).toBe(false);
  });
});

describe('coming back after macOS asks to quit and reopen', () => {
  const MIN = 60 * 1000;

  it('opens the first run where it was left, not at the welcome', () => {
    const store = memory();
    saveMark(store, '0.18.0', 'started');
    savePlace(store, 'screen', 0);
    expect(shouldShow(store, '', 2 * 24 * 60 * MIN)).toBe(true);
    expect(resumeAt(store, 2 * 24 * 60 * MIN)).toBe('screen');
  });
});

describe('Sentinel in the tour (BLG-1807)', () => {
  it('shows only what a sentinel can wait for, each a character of its own with an answer to tap', () => {
    for (const of of [(x: (typeof TOUR_SENTINELS)[number]) => x.id, (x: (typeof TOUR_SENTINELS)[number]) => x.bot.name, (x: (typeof TOUR_SENTINELS)[number]) => x.bot.species]) expect(new Set(TOUR_SENTINELS.map(of)).size).toBe(TOUR_SENTINELS.length);
    expect(TOUR_SENTINELS.every((x) => triggerAvailable(x.trigger) && x.answers.length >= 2)).toBe(true);
  });
});
