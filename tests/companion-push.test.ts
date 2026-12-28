import { describe, expect, it } from 'vitest';
import { AWAY_AFTER_MS, type PushContext, deliver } from '../src/companion/push.js';

const base: PushContext = { linked: false, onScreen: new Set(), inFront: false, macFront: false, canPush: true };

describe('when to tell the phone', () => {
  it('notifies only after five minutes away from the Mac (BLG-360)', () => {
    // Used the Mac in the last five minutes: held, linked in the background or not.
    expect(deliver({ kind: 'needsYou' }, { ...base, macIdleMs: 4 * 60_000 })).toBe('held');
    expect(deliver({ kind: 'needsYou' }, { ...base, linked: true, macIdleMs: 30_000 })).toBe('held');
    // Away: a push, or a nudge to a phone kept linked in the background.
    expect(deliver({ kind: 'needsYou' }, { ...base, macIdleMs: AWAY_AFTER_MS + 1 })).toBe('push');
    expect(deliver({ kind: 'needsYou' }, { ...base, linked: true, macIdleMs: AWAY_AFTER_MS + 1 })).toBe('nudge');
    // A Beluga window left in front doesn't count when the keyboard and mouse say you're away.
    expect(deliver({ kind: 'needsYou' }, { ...base, macFront: true, macIdleMs: AWAY_AFTER_MS + 1 })).toBe('push');
  });
});
