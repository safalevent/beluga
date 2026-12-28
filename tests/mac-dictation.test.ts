import { describe, expect, it } from 'vitest';
import { cleanWords, parseAccel, spoken } from '../packages/mac/src/lib/dictation-model.js';

describe('the talk shortcut', () => {
  it('refuses what typing needs: a letter, digit or Space alone (or with Shift), Escape and Enter', () => {
    expect(parseAccel('D')).toBeUndefined();
    expect(parseAccel('Shift+Space')).toBeUndefined();
    expect(parseAccel('Alt+Escape')).toBeUndefined();
    expect(parseAccel('Nope+D')).toBeUndefined();
    // A function key alone is fine.
    expect(parseAccel('F5')).toMatchObject({ code: 'F5' });
  });
});

describe('the words', () => {
  it('drops what Whisper says about the sound, and keeps a space from the word before', () => {
    expect(cleanWords('[BLANK_AUDIO]')).toBe('');
    expect(cleanWords(' (music) Fix the login  ♪ ')).toBe('Fix the login');
    expect(spoken('', 'Fix it')).toBe('Fix it');
    expect(spoken('Hi.', 'Fix it')).toBe(' Fix it');
    expect(spoken('Hi. ', 'Fix it')).toBe('Fix it');
  });
});
