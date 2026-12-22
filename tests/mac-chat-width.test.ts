import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, chatWidthOf } from '../packages/mac/src/lib/prefs.js';

describe('conversation width (BLG-697)', () => {
  it('moves a Wide saved as the old default to the full window', () => {
    expect(chatWidthOf({ ...DEFAULT_PREFS, chatWidth: 'wide' })).toBe('full');
  });
});
