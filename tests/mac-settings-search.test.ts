import { describe, expect, it } from 'vitest';
import { changedSettings } from '../packages/mac/src/dialogs/changed-settings.js';
import { SETTINGS } from '../packages/mac/src/dialogs/settings-index.js';
import { Settings } from '../src/shared/settings-schema.js';

describe('settings Beluga decides by itself', () => {
  const window = { scratchTab: true, splitHeader: 'compact' } as const;

  it('shows none on Beluga’s defaults, and keeps what you chose before, with a way back', () => {
    const fresh = Settings.parse({});
    expect(changedSettings(fresh, window)).toEqual([]);

    const mine = Settings.parse({ contextMeter: false, notify: { muteLater: false, done: false }, branchPins: { unshipped: 'merge', uncommitted: 'merge', open: 'x' } });
    const changed = changedSettings(mine, { ...window, scratchTab: false });
    expect(changed.map((c) => c.label)).toEqual(['Context meter', 'Scratch tab', 'Mute chats in Later', 'Main button']);
    // Every one shown is one the search can open.
    for (const c of changed) expect(SETTINGS.some((e) => e.pane === 'advanced' && e.label === c.label)).toBe(true);
    // Going back changes that setting alone.
    const back = Object.assign({}, mine, ...changed.map((c) => c.daemon ?? {})) as Settings;
    expect(changedSettings(back, window)).toEqual([]);
    expect(back.notify.done).toBe(false);
    expect(back.branchPins).toEqual({ open: 'x' });
  });
});
