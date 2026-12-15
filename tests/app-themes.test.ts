import { describe, expect, it } from 'vitest';
import { THEMES, contrast, themeFor, themeIdOf, themePatch } from '../packages/mac/src/lib/themes.js';
import { TERMINAL_PRESETS } from '../packages/mac/src/lib/terminal-themes.js';

const picked = { lightTheme: 'light', darkTheme: 'dark' };

describe('the window themes (BLG-696)', () => {
  it('has unique ids, Light and Dark first-class, and a terminal theme that exists for each one that names it', () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['light', 'dark', 'super-dark', 'oled', 'dracula', 'mocha', 'latte']));
    for (const t of THEMES) if (t.term) expect(TERMINAL_PRESETS.map((p) => p.name)).toContain(t.term);
  });

  it.each(THEMES.map((t) => [t.name, t] as const))('%s is readable', (_, t) => {
    const k = t.colors;
    for (const surface of [k.bg, k.raised, k.sidebar]) {
      // 6: the well-known themes' own text sits at 6–7 (Latte, Frappé, Dawn), well over WCAG's 4.5.
      expect(contrast(k.text, surface), `text on ${surface}`).toBeGreaterThanOrEqual(6);
      expect(contrast(k.text2, surface), `secondary text on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(k.text3, surface), `faint text on ${surface}`).toBeGreaterThanOrEqual(2.4);
    }
    for (const state of [k.ok, k.warn, k.error, k.info, k.claude]) expect(contrast(state, k.bg), `${state} on ${k.bg}`).toBeGreaterThanOrEqual(2.4);
  });

  it('falls back to Light or Dark for an unknown theme or one of the other base', () => {
    expect(themeIdOf('dracula', 'dark')).toBe('dracula');
    expect(themeIdOf('dracula', 'light')).toBe('light');
    expect(themeIdOf('gone', 'dark')).toBe('dark');
    expect(themeIdOf(undefined, 'light')).toBe('light');
    expect(themeFor('dark', { ...picked, darkTheme: 'oled' }).id).toBe('oled');
    expect(themeFor('light', { ...picked, darkTheme: 'oled' }).id).toBe('light');
  });

  it('shows a picked theme at once, with its own accent when you had the system’s', () => {
    expect(themePatch('dracula', { appearance: 'light', accent: 'system' }, 'light')).toEqual({ darkTheme: 'dracula', appearance: 'dark', accent: 'theme' });
    expect(themePatch('dracula', { appearance: 'system', accent: 'rose' }, 'dark')).toEqual({ darkTheme: 'dracula' });
    expect(themePatch('super-dark', { appearance: 'dark', accent: 'system' }, 'dark')).toEqual({ darkTheme: 'super-dark' });
    expect(themePatch('latte', { appearance: 'dark', accent: 'theme' }, 'dark')).toEqual({ lightTheme: 'latte', appearance: 'light' });
    expect(themePatch('nope', { appearance: 'dark', accent: 'system' }, 'dark')).toEqual({});
  });
});
