import { describe, expect, it } from 'vitest';
import { importPatch, themeOf } from '../packages/mac/src/lib/terminal-import-model.js';
import type { TermColors, TerminalLook } from '../src/terminal/import/look.js';

const ansi = (fill: string | null = null): Array<string | null> => Array.from({ length: 16 }, (_, i) => (i === 1 ? '#ff0000' : fill));
const dark: TermColors = { background: '#1e1e2e', foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#585b70', ansi: ansi() };
const light: TermColors = { background: '#eff1f5', foreground: '#4c4f69', ansi: ansi() };

describe('bringing a terminal’s look into Beluga’s', () => {
  it('turns a look into your terminal settings, kept within what Settings offers', () => {
    const look: TerminalLook = { theme: { name: 'Mocha', colors: dark }, font: 'JetBrains Mono', fontSize: 13.3, lineHeight: 2, cursor: 'bar', cursorBlink: false, scrollback: 12_000, optionMeta: false };
    const { patch, skippedFont } = importPatch(look, 'Ghostty');
    expect(patch).toEqual({ termTheme: { name: 'Mocha', colors: dark, from: 'Ghostty' }, termFont: 'JetBrains Mono', termFontSize: 13.5, termLineHeight: 1.6, termCursor: 'bar', termCursorBlink: false, termScrollback: 10_000, termOptionMeta: false });
    expect(skippedFont).toBeUndefined();
    expect(importPatch({ fontSize: 40 }, 'x').patch).toEqual({ termFontSize: 22 });
  });
});

describe('the colours xterm draws with', () => {
  it('reads a saved theme back, and drops one that isn’t', () => {
    expect(themeOf({ name: 'Mocha', from: 'Ghostty', colors: { ...dark, background: 'red', ansi: ['#000000'] } })).toEqual({ name: 'Mocha', from: 'Ghostty', colors: { foreground: '#cdd6f4', cursor: '#f5e0dc', selection: '#585b70', ansi: ['#000000', ...Array(15).fill(null)] } });
    expect(themeOf(null)).toBeNull();
    expect(themeOf({ colors: { background: '#000000' } })).toBeNull();
    expect(themeOf({ colors: dark, light })?.light?.background).toBe('#eff1f5');
  });
});
