import { describe, expect, it } from 'vitest';
import { DIAL_STALE_MS, onResume, retryDelay } from '../packages/companion/lib/link/resume.js';
import { BACKGROUND_GRACE_MS } from '../src/companion/protocol.js';

/**
 * The phone coming back to the front (BLG-105, packages/companion/lib/link/resume.ts): Kayra came
 * back from another app and the phone sat "linked" on a dead link until the app was restarted.
 */

const now = 1_000_000;

describe('coming back to the front', () => {
  it('replaces a link left "open" past the grace (Android froze it instead of closing it)', () => {
    expect(onResume({ phase: 'open', now, awayAt: now - BACKGROUND_GRACE_MS })).toEqual({ do: 'open', replace: true });
    expect(onResume({ phase: 'open', now, awayAt: now - 10 * 60_000, probing: true })).toEqual({ do: 'open', replace: true });
  });

  it('never dials twice at once, but replaces a dial that got stuck', () => {
    expect(onResume({ phase: 'dialing', now, dialingSince: now - 2_000, awayAt: now - 1_000 })).toEqual({ do: 'none' });
    expect(onResume({ phase: 'dialing', now, dialingSince: now - DIAL_STALE_MS })).toEqual({ do: 'open', replace: true });
    // A dial frozen with the app for long is as stale as the link would be.
    expect(onResume({ phase: 'dialing', now, dialingSince: now - 20_000, awayAt: now - 20_000 })).toEqual({ do: 'open', replace: true });
    // Rapid switching: each resume finds the first dial and leaves it alone.
    for (let i = 0; i < 20; i++) {
      const t = now + i * 300;
      expect(onResume({ phase: 'dialing', now: t, dialingSince: now, awayAt: t - 200 })).toEqual({ do: 'none' });
    }
  });
});

describe('trying again by itself while you look', () => {
  it('never in the background, never while open or dialing, never for a refusal', () => {
    expect(retryDelay({ phase: 'closed', active: false, attempt: 0 })).toBeUndefined();
    for (const phase of ['open', 'dialing', 'refused', 'idle'] as const) expect(retryDelay({ phase, active: true, attempt: 0 })).toBeUndefined();
  });
});
