import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, normalizeLayout } from '../packages/mac/src/lib/panel-model.js';

describe('the chat’s Plan tab', () => {
  it('sits first in the top pane, also in a layout saved before it existed', () => {
    expect(DEFAULT_LAYOUT.top[0]).toBe('plan');
    expect(normalizeLayout({ top: ['changes', 'files'], bottom: ['terminal'] }).top).toContain('plan');
  });
});
