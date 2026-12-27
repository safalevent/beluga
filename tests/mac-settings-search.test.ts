import { describe, expect, it } from 'vitest';
import { changedSettings } from '../packages/mac/src/dialogs/changed-settings.js';
import { PANES, SETTINGS } from '../packages/mac/src/dialogs/settings-index.js';
import { Settings } from '../src/shared/settings-schema.js';
import { flatHits, foldText, searchSettings } from '../packages/mac/src/lib/settings-search.js';

/** Settings search (BLG-740): find a setting by typing, and jump to its row. */

const search = (q: string) => searchSettings(q, SETTINGS, PANES);
const top = (q: string) => flatHits(search(q))[0];

describe('matching', () => {
  it('folds case, accents, curly quotes and odd dashes', () => {
    expect(foldText('  Only when Beluga ISN’T  in front ')).toBe('only when beluga isnt in front');
    expect(foldText('Over Wi‑Fi')).toBe('over wi-fi');
    expect(foldText('Café')).toBe('cafe');
  });

  it('finds the settings the issue names, best first', () => {
    expect(top('Text size')).toMatchObject({ pane: 'appearance', label: 'Text size' });
    expect(top('text s')).toMatchObject({ pane: 'appearance', label: 'Text size' });
    expect(top('launch flags')).toMatchObject({ pane: 'advanced', label: 'Launch flags' });
    expect(top('tunnel')).toMatchObject({ pane: 'people', label: 'How friends reach you' });
  });
});

describe('every static setting', () => {
  it('is found by its label, and by its first half', () => {
    for (const e of SETTINGS) {
      const whole = flatHits(search(e.label));
      expect(whole.some((h) => h.entry === e), `"${e.label}" (${e.pane})`).toBe(true);
      const part = e.label.slice(0, Math.max(3, Math.ceil(e.label.length / 2)));
      expect(flatHits(search(part)).some((h) => h.entry === e), `"${part}" for "${e.label}"`).toBe(true);
    }
  });
});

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
