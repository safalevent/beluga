import { describe, expect, it } from 'vitest';
import { isAway } from '../packages/mac/src/lib/dictation-away-model.js';
import { cleanWords, parseAccel, spoken } from '../packages/mac/src/lib/dictation-model.js';
import { voiceModelPrefOf } from '../packages/mac/src/lib/prefs.js';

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
  it('drops a model’s notes on the sound, and keeps a space from the word before', () => {
    expect(cleanWords('[BLANK_AUDIO]')).toBe('');
    expect(cleanWords(' (music) Fix the login  ♪ ')).toBe('Fix the login');
    expect(spoken('', 'Fix it')).toBe('Fix it');
    expect(spoken('Hi.', 'Fix it')).toBe(' Fix it');
    expect(spoken('Hi. ', 'Fix it')).toBe('Fix it');
  });
});

it('shows a dictation in the pill while its message box is out of sight, and all of one that has none', () => {
  expect(isAway('listening', true, true)).toBe(false);
  expect(isAway('listening', false, true)).toBe(true);
  // In a chat, getting ready and what esc asks show in its box, also when you come back to it.
  expect(isAway('kept', false, true)).toBe(false);
  expect(isAway('getting', false, true, true)).toBe(true);
  expect(isAway('kept', false, true, true)).toBe(true);
  expect(isAway('off', false, true, true)).toBe(false);
});

it('a saved Whisper or Parakeet choice still keeps the sound on the computer', () => {
  expect(['whisper-turbo', 'parakeet', 'claude', 'suggested', 7].map(voiceModelPrefOf)).toEqual(['tinyasr', 'tinyasr', 'claude', 'suggested', 'suggested']);
});
