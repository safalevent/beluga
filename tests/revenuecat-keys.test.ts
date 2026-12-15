import { describe, expect, it } from 'vitest';
import { REVENUECAT_KEY, revenueCatKeyProblem } from '../src/shared/revenuecat-keys.js';
import { STRIPE_KEY } from '../src/shared/stripe-keys.js';

// Built at runtime so secret scanners don't flag the test file.
const key = (tail: string): string => ['sk', tail].join('_');

describe('revenueCatKeyProblem', () => {
  it('accepts a V2 secret key, including a tail with _ or -', () => {
    const plain = key('AbCdEfGhIjKlMnOpQrStUvWx');
    expect(revenueCatKeyProblem(plain)).toBeUndefined();
    expect(REVENUECAT_KEY.test(plain)).toBe(true);
    expect(revenueCatKeyProblem(key('Abcd_efgh-ijkl_mnop-qrst'))).toBeUndefined();
  });

  it('refuses Stripe keys, public SDK keys, OAuth tokens, a too-short sk_ key and anything else', () => {
    const stripe = [['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0'].join('_'), ['rk', 'test', 'A1b2C3d4E5f6G7h8I9j0'].join('_'), ['pk', 'live', 'A1b2C3d4E5f6G7h8I9j0'].join('_'), ['whsec', 'A1b2C3d4E5f6G7h8I9j0'].join('_')];
    const others = ['appl', 'goog', 'amzn', 'atk', 'rtk'].map((prefix) => [prefix, 'AbCdEfGhIjKlMnOp'].join('_'));
    for (const bad of [...stripe, ...others, '', 'hello world', key('short')]) expect(revenueCatKeyProblem(bad), bad).toBeDefined();
  });

  it('a RevenueCat key never looks like a Stripe key', () => {
    expect(STRIPE_KEY.test(key('AbCdEfGhIjKlMnOpQrStUvWx'))).toBe(false);
  });
});
