import { describe, expect, it } from 'vitest';
import { matches, moveActive } from '../packages/mac/src/components/select-model.js';

type O = { value: string; label: string; description?: string; keywords?: string[]; disabled?: boolean };
const opt = (label: string, extra: Partial<O> = {}): O => ({ value: label.toLowerCase(), label, ...extra });
const trust = [opt('Can’t use my Claude'), opt('Ask me each time', { description: 'You approve each request.' }), opt('Trusted'), opt('Full trust', { disabled: true })];

describe('searching a long list', () => {
  it('matches every word anywhere in the label, value, description or keywords, ignoring case and accents', () => {
    expect(matches(opt('feature/Payments-retry'), 'pay retry')).toBe(true);
    expect(matches(opt('feature/payments'), 'pay retry')).toBe(false);
    expect(matches(opt('Ask me each time', { description: 'You approve each request.' }), 'APPROVE')).toBe(true);
    expect(matches(opt('main', { keywords: ['default'] }), 'default')).toBe(true);
    expect(matches(opt('Café'), 'cafe')).toBe(true);
    expect(matches(opt('anything'), '   ')).toBe(true);
  });
});

describe('the keyboard in the menu', () => {
  it('↑↓ move and stop at the ends, skipping what you can’t pick', () => {
    expect(moveActive(trust, 0, 'ArrowDown')).toBe(1);
    expect(moveActive(trust, 2, 'ArrowDown')).toBe(2); // Full trust is off: stays on Trusted
    expect(moveActive(trust, 0, 'ArrowUp')).toBe(0);
    expect(moveActive(trust, -1, 'ArrowDown')).toBe(0);
    expect(moveActive(trust, -1, 'ArrowUp')).toBe(2);
    expect(moveActive(trust, 1, 'Home')).toBe(0);
    expect(moveActive(trust, 0, 'End')).toBe(2);
    expect(moveActive([], 0, 'ArrowDown')).toBe(-1);
  });
});
