import { describe, expect, it } from 'vitest';
import { PANES, SETTINGS } from '../packages/mac/src/dialogs/settings-index.js';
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
    expect(top('scratch tab')).toMatchObject({ pane: 'claude', label: 'Show the Scratch tab' });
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
