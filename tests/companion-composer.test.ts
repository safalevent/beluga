import { describe, expect, it } from 'vitest';
import { composerPlan } from '../packages/companion/lib/composer.js';

/** The phone composer's one round button (packages/companion/lib/composer.ts, BLG-107). */
const base = { working: false, hasText: false, photos: 0, canSteer: true, canStop: true };

describe('composerPlan', () => {
  it('queues by default while Claude works, with Steer a long-press away', () => {
    expect(composerPlan({ ...base, working: true, hasText: true })).toEqual({ tap: 'queue', more: ['queue', 'steer'] });
  });

  it('queues photos: a steer takes words only', () => {
    expect(composerPlan({ ...base, working: true, hasText: true, photos: 2 })).toEqual({ tap: 'queue', more: [] });
    expect(composerPlan({ ...base, working: true, photos: 1 })).toEqual({ tap: 'queue', more: [] });
  });
});
