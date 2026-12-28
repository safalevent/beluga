import { describe, expect, it } from 'vitest';
import { TALK_ID, bindingsOf, pressed, refusal, shortcutFor } from '../packages/mac/src/lib/shortcuts-model.js';

/** Keyboard shortcuts you can change (BLG-289): chords, matching, clashes, assigning. */
const press = (key: string, code: string, m: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({ key, code, metaKey: Boolean(m.meta), ctrlKey: Boolean(m.ctrl), altKey: Boolean(m.alt), shiftKey: Boolean(m.shift) });

describe('pressing them', () => {
  const b = bindingsOf({});

  it('never reads a letter you typed as another key: Dvorak ⌘V pastes, it doesn’t Stop', () => {
    // On Dvorak the V key is where "." is on a US keyboard.
    const paste = press('v', 'Period', { meta: true });
    expect(pressed(b, 'conv-stop', paste)).toBe(false);
    expect(shortcutFor(b, paste, ['conv-stop', 'help-keys'])).toBeUndefined();
    // ⌘X there is where ⌘B is: still Cut, even with ⌘B given to something.
    const mine = bindingsOf({ 'ws-run': ['Cmd+B'] });
    expect(shortcutFor(mine, press('x', 'KeyB', { meta: true }), ['ws-run'])).toBeUndefined();
    expect(pressed(mine, 'ws-run', press('x', 'KeyB', { meta: true }))).toBe(false);
  });
});

describe('changing them', () => {
  it('refuses what macOS keeps and what would type', () => {
    expect(refusal('ws-run', 'Cmd+Q')).toMatch(/Quit Beluga/);
    expect(refusal('ws-run', 'Cmd+C')).toMatch(/Copy/);
    expect(refusal('ws-run', 'K')).toMatch(/would type/);
    expect(refusal('ws-run', 'Shift+K')).toMatch(/would type/);
    expect(refusal('ws-run', 'F5')).toBeUndefined();
    // ⌥ and a character key types on many keyboards (⌥3 is # on a British Mac): never a shortcut.
    expect(refusal('go-search', 'Alt+3')).toMatch(/types a character/);
    expect(refusal('go-search', 'Alt+Shift+L')).toMatch(/types a character/);
    expect(refusal('go-search', 'Alt+Cmd+3')).toBeUndefined();
    expect(refusal('go-search', 'Alt+Up')).toBeUndefined();
    expect(refusal('ws-run', 'Escape')).toMatch(/esc/);
    // A page's own key may be a letter alone (C makes a task outside a field).
    expect(refusal('page-new', 'T')).toBeUndefined();
    expect(refusal('composer-mode', 'Shift+Tab')).toBeUndefined();
    expect(refusal(TALK_ID, 'Alt+Enter')).toMatch(/pick another/);
  });
});
