import { describe, expect, it } from 'vitest';
import { AUTO_AWAY, idleStep } from '../../src/net/mesh/idle-away.js';
import { shown } from '../../src/net/mesh/presence.js';

/**
 * Friends saw "away" after Theo set himself Online (BLG-1501): his idle Mac mini's timer turned the
 * account's status to Away while he worked on the MacBook, and again after he chose Online by hand.
 * Now Away by idle is the account's: only when none of his computers is used.
 */

describe('the idle rule (BLG-1501)', () => {
  const T = 10 * 60_000;
  const now = 1_000_000_000;

  it('turns only a plain Online to Away, and only its own Away back', () => {
    expect(idleStep({ state: 'online' }, now - T, now, T)).toBe('away');
    expect(idleStep({ state: 'online' }, now - 60_000, now, T)).toBeUndefined();
    expect(idleStep(AUTO_AWAY, now - 1_000, now, T)).toBe('online');
    expect(idleStep(AUTO_AWAY, now - 2 * T, now, T)).toBeUndefined();
    // Set by hand: Away, Do Not Disturb, Appear Offline, custom text and a timed status are never touched.
    for (const p of [{ state: 'away' as const }, { state: 'dnd' as const }, { state: 'offline' as const }, { state: 'online' as const, note: 'shipping' }, { state: 'online' as const, emoji: '🐋' }, { state: 'online' as const, until: now + T }]) {
      expect(idleStep(p, now - 2 * T, now, T)).toBeUndefined();
      expect(idleStep(p, now, now, T)).toBeUndefined();
    }
  });

  it('tells friends Away, not that it was the idle rule', () => {
    expect(shown(AUTO_AWAY)).toEqual({ state: 'away' });
  });
});
