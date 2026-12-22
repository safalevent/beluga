import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { launchRevenueCat } from '../src/core/revenuecat-launch.js';
import { revenueCatOf, revenuecatPath } from '../src/core/revenuecat-earnings.js';
import { launchEarnings } from '../src/core/stripe-launch.js';
import { Store, initialState } from '../src/core/store.js';

describe('RevenueCat in the demo daemon', () => {
  it('connects bob-api beside Stripe, leaves Stripe-billed apps to Stripe, and keeps nothing on disk', async () => {
    const store = new Store(initialState('room'));
    const session = {};
    const stopStripe = launchEarnings({ session, store, demo: true });
    const stop = launchRevenueCat({ session, store, demo: true });
    store.dispatch({ type: 'projects', projects: [{ id: 'p1', name: 'bob-api', root: '/code/bob-api', base: 'main', workspaces: [] }] });
    try {
      await vi.waitFor(() => {
        const apps = store.getState().revenuecat['/code/bob-api']?.apps ?? [];
        expect(Object.fromEntries(apps.map((a) => [a.name, a.reason]))).toMatchObject({
          'App Store': 'store',
          'Play Store': 'store',
          'Web Billing': 'stripe',
          'PROD (Stripe)': 'stripe',
          '(Stripe) SANDBOX': 'sandbox',
        });
      }, { timeout: 5000 });
      await revenueCatOf(session).settled();
      const rc = store.getState().revenuecat['/code/bob-api']!;
      expect(rc.totals?.[0]?.amount).toBeGreaterThan(0);
      expect(rc.error).toBeUndefined();
      expect(existsSync(revenuecatPath())).toBe(false);
      expect(JSON.stringify(store.getState())).not.toMatch(/sk_[A-Za-z0-9_-]{16,}/);
    } finally {
      stop();
      stopStripe();
    }
  });
});
