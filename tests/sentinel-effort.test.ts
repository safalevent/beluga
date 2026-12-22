import { describe, expect, it } from 'vitest';
import { stepEffort } from '../src/core/sentinel/model.js';

/** BLG-498: an Ask Your Agent step's effort reaches its run, when its model takes it. */

describe('stepEffort', () => {
  it('a known effort its model takes; none, an unknown word or one the model doesn’t take: Settings’', () => {
    expect(stepEffort({ effort: 'high' }, undefined)).toBe('high');
    expect(stepEffort({ effort: 'high' }, ['low', 'medium', 'high'])).toBe('high');
    expect(stepEffort({ effort: 'max' }, ['low', 'medium', 'high'])).toBeUndefined();
    expect(stepEffort({ effort: 'turbo' }, undefined)).toBeUndefined();
    expect(stepEffort({}, ['high'])).toBeUndefined();
  });
});

