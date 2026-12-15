import { describe, expect, it } from 'vitest';
import { DONE_KEY, PLACE_KEY, PREFS_KEY, RESUME_MS, clearPlace, resumeAt, saveMark, savePlace, shouldShow, stepBy, wasDone, stepsFor, lastSettingOf } from '../packages/mac/src/onboarding/onboarding-model.js';
import { TOUR_SENTINELS } from '../packages/mac/src/onboarding/sentinel-tour.js';
import { accessAllows, stepAvailable, triggerAvailable } from '../src/core/sentinel/model.js';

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

  it('stays away once finished or skipped, whatever version is installed next', () => {
    const store = memory();
    saveMark(store, '0.6.3', 'finished');
    expect(shouldShow(store)).toBe(false);
    saveMark(store, '0.6.3', 'skipped');
    expect(shouldShow(store)).toBe(false);
  });

  it('comes back after quitting halfway, even though picking a theme wrote preferences', () => {
    const store = memory({ [PREFS_KEY]: '{"appearance":"dark"}' });
    saveMark(store, '0.6.3', 'started');
    expect(shouldShow(store)).toBe(true);
  });

  it('shows when asked with ?welcome', () => {
    const store = memory();
    saveMark(store, '1.0.0', 'finished');
    expect(shouldShow(store, '?welcome')).toBe(true);
  });

  it('treats an unreadable mark as done, and storage that throws as nothing to show', () => {
    expect(shouldShow(memory({ [DONE_KEY]: 'not json' }))).toBe(false);
    expect(shouldShow({ getItem: () => { throw new Error('off'); }, setItem: () => undefined })).toBe(false);
  });

  it('keeps what it saved: the version, when, and how', () => {
    const store = memory();
    expect(saveMark(store, '0.7.0', 'finished', 42)).toEqual({ version: '0.7.0', at: 42, how: 'finished' });
    expect(JSON.parse(store.data.get(DONE_KEY)!)).toEqual({ version: '0.7.0', at: 42, how: 'finished' });
    expect(() => saveMark({ getItem: () => null, setItem: () => { throw new Error('full'); } }, '1', 'finished')).not.toThrow();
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

  it('brings a replay back to a permission step left a few minutes ago, and only that', () => {
    const store = memory();
    saveMark(store, '0.18.0', 'finished');
    savePlace(store, 'accessibility', 0);
    expect(shouldShow(store, '', 2 * MIN)).toBe(true);
    expect(resumeAt(store, 2 * MIN)).toBe('accessibility');
    expect(shouldShow(store, '', RESUME_MS + MIN)).toBe(false);
    savePlace(store, 'scratch', 0);
    expect(shouldShow(store, '', MIN)).toBe(false);
    expect(wasDone(store)).toBe(true);
  });

  it('starts from the welcome once finished or skipped, or with nothing worth coming back to', () => {
    const store = memory();
    savePlace(store, 'disk', 0);
    saveMark(store, '0.18.0', 'skipped');
    clearPlace(store);
    expect(resumeAt(store, MIN)).toBeUndefined();
    expect(shouldShow(store, '', MIN)).toBe(false);
    expect(resumeAt(memory({ [PLACE_KEY]: '{"step":"nowhere","at":0}' }))).toBeUndefined();
    expect(resumeAt(memory({ [PLACE_KEY]: 'not json' }))).toBeUndefined();
  });
});

describe('the new tour and phone steps', () => {
  it('a build that cannot send usage statistics ends on the phone, as it always did (BLG-922)', () => {
    const steps = stepsFor(false);
    expect(steps).not.toContain('share');
    expect(lastSettingOf(steps)).toBe('phone');
    expect(lastSettingOf(stepsFor(true))).toBe('share');
    expect(stepBy('phone', 1, steps)).toBe('ready');
    expect(stepBy('ready', -1, steps)).toBe('phone');
    // Left on the step it no longer has (resumed): on to the next one, or back to the one before.
    expect(stepBy('share', 1, steps)).toBe('ready');
    expect(stepBy('share', -1, steps)).toBe('phone');
  });
});

describe('Sentinel in the tour (BLG-362)', () => {
  it('builds only sentinels Sentinel really allows', () => {
    expect(new Set(TOUR_SENTINELS.map((x) => x.id)).size).toBe(TOUR_SENTINELS.length);
    // Different triggers and steps each time: the point is how far the same parts go.
    expect(new Set(TOUR_SENTINELS.map((x) => x.trigger)).size).toBeGreaterThanOrEqual(4);
    expect(new Set(TOUR_SENTINELS.flatMap((x) => x.steps.map((st) => st.kind))).size).toBeGreaterThanOrEqual(7);
    for (const x of TOUR_SENTINELS) {
      expect(triggerAvailable(x.trigger)).toBe(true);
      expect(x.said).toHaveLength(3);
      expect(x.steps.length).toBeGreaterThan(0);
      for (const st of x.steps) {
        expect(stepAvailable(st.kind)).toBe(true);
        expect(accessAllows(x.access, st.kind, st.where), `${x.id}: ${st.kind} with ${x.access}`).toBe(true);
      }
    }
  });
});
