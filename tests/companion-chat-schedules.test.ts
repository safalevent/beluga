import { describe, expect, it } from 'vitest';
import { phoneMay } from '../src/companion/coverage.js';

describe('a chat’s schedules on the phone', () => {
  it('the phone may run and pause them, and never create or edit one', () => {
    expect(phoneMay('sentinel.run')).toBe(true);
    expect(phoneMay('sentinel.pause')).toBe(true);
    expect(phoneMay('sentinel.forChat')).toBe(true);
    expect(phoneMay('sentinel.create')).toBe(false);
    expect(phoneMay('sentinel.update')).toBe(false);
  });
});
