import { afterEach, describe, expect, it } from 'vitest';
import { MAC_SHORTCUTS_FOR_TESTS, OFF_MAC_KEYS, type Bindings, chordsOf, clashes, keysOn, menuAccel, primaryKey, setKeyPlatform, shortcutFor } from '../packages/mac/src/lib/shortcuts-model.js';

const press = (key: string, code: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

afterEach(() => setKeyPlatform('mac'));

describe('shortcuts on Linux and Windows (BLG-525)', () => {
  it('reads Ctrl as the main modifier, and the Windows key where a Mac has ⌃', () => {
    setKeyPlatform('windows');
    expect(chordsOf(press('k', 'KeyK', { ctrlKey: true }))[0]).toBe('Cmd+K');
    expect(chordsOf(press('k', 'KeyK', { metaKey: true }))[0]).toBe('Ctrl+K');
    expect(primaryKey({ metaKey: false, ctrlKey: true })).toBe(true);
    setKeyPlatform('mac');
    expect(chordsOf(press('k', 'KeyK', { metaKey: true }))[0]).toBe('Cmd+K');
    expect(primaryKey({ metaKey: false, ctrlKey: true })).toBe(false);
  });

  it('leaves Ctrl+V to paste on a Windows Dvorak keyboard, where V sits on the "." key', () => {
    setKeyPlatform('windows');
    const b: Bindings = { 'conv-stop': ['Cmd+.'] };
    expect(shortcutFor(b, press('v', 'Period', { ctrlKey: true }), ['conv-stop'])).toBeUndefined();
    expect(shortcutFor(b, press('.', 'KeyE', { ctrlKey: true }), ['conv-stop'])).toBe('conv-stop');
  });

  it('gives Electron a menu accelerator with the Super key on Linux', () => {
    setKeyPlatform('linux');
    expect(menuAccel('Ctrl+Cmd+S')).toBe('Super+CmdOrCtrl+S');
  });

  it('gives the defaults that use ⌃ keys of their own, with no clash between them', () => {
    expect(keysOn('toggle-sidebar', ['Ctrl+Cmd+S'], 'mac')).toEqual(['Ctrl+Cmd+S']);
    expect(keysOn('toggle-sidebar', ['Ctrl+Cmd+S'], 'linux')).toEqual(['Cmd+B']);
    const offMac: Bindings = Object.fromEntries(MAC_SHORTCUTS_FOR_TESTS.map((d) => [d.id, keysOn(d.id, d.keys, 'windows')]));
    expect(clashes(offMac)).toEqual([]);
    // Nothing off the Mac still leans on ⌃ (the Windows key) out of the box.
    for (const d of MAC_SHORTCUTS_FOR_TESTS) for (const k of keysOn(d.id, d.keys, 'linux')) expect(k.startsWith('Ctrl+'), `${d.id} ${k}`).toBe(false);
    expect(Object.keys(OFF_MAC_KEYS).every((id) => MAC_SHORTCUTS_FOR_TESTS.some((d) => d.id === id))).toBe(true);
  });
});
