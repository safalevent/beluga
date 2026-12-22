import { describe, expect, it } from 'vitest';
import { accelLabel, cleanWords, downsample, parseAccel, spoken, wavFromFloats } from '../packages/mac/src/lib/dictation-model.js';

describe('the talk shortcut', () => {
  it('reads accelerators as Tauri writes them, and shows them as a Mac does', () => {
    expect(parseAccel('Alt+Space')).toEqual({ cmd: false, ctrl: false, alt: true, shift: false, code: 'Space' });
    expect(parseAccel('CommandOrControl+Shift+D')).toEqual({ cmd: true, ctrl: false, alt: false, shift: true, code: 'KeyD' });
    expect(accelLabel('Alt+Space')).toBe('⌥Space');
    expect(accelLabel('Control+Alt+Shift+CommandOrControl+1')).toBe('⌃⌥⇧⌘1');
  });

  it('refuses what typing needs: a letter, digit or Space alone (or with Shift), Escape and Enter', () => {
    expect(parseAccel('D')).toBeUndefined();
    expect(parseAccel('Shift+Space')).toBeUndefined();
    expect(parseAccel('Alt+Escape')).toBeUndefined();
    expect(parseAccel('Nope+D')).toBeUndefined();
    // A function key alone is fine.
    expect(parseAccel('F5')).toMatchObject({ code: 'F5' });
  });
});

describe('the recording', () => {
  it('goes down to 16 kHz, averaging what each sample covers', () => {
    const at48 = new Float32Array(4800).fill(0.5);
    const out = downsample(at48, 48_000);
    expect(out.length).toBe(1600);
    expect(out[0]).toBeCloseTo(0.5);
    expect(downsample(new Float32Array([1, 2]), 16_000)).toEqual(new Float32Array([1, 2]));
  });

  it('becomes a 16-bit mono WAV, clipped to range', () => {
    const w = wavFromFloats(new Float32Array([0, 1, -1, 2]));
    const v = new DataView(w.buffer);
    expect(new TextDecoder().decode(w.subarray(0, 4))).toBe('RIFF');
    expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint32(40, true)]).toEqual([1, 16_000, 8]);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)]).toEqual([0, 32767, -32768, 32767]);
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
