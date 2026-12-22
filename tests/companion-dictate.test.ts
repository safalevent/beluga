import { describe, expect, it } from 'vitest';
import { cleanTranscript, joinPcm, MAX_BYTES, wavOf } from '../packages/companion/lib/dictate.js';

/** The Ask sheet's microphone: what the on-device Whisper writes, into the field (packages/companion/lib/dictate.ts). */
describe('phone dictation', () => {
  it('keeps the words and drops what Whisper says about the sound', () => {
    expect(cleanTranscript(' [BLANK_AUDIO] ')).toBe('');
    expect(cleanTranscript('(music) Run the tests  [ Silence ] and send me a screenshot ♪')).toBe('Run the tests and send me a screenshot');
    expect(cleanTranscript('*coughs* Fix the login')).toBe('Fix the login');
  });

  it('joins the recording, capped at two minutes and whole samples', () => {
    expect([...joinPcm([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])])]).toEqual([1, 2, 3, 4]);
    expect(joinPcm([new Uint8Array(MAX_BYTES), new Uint8Array(100)]).length).toBe(MAX_BYTES);
  });

  it('wraps the recording as the WAV the Mac reads (16 kHz mono 16-bit)', () => {
    const w = wavOf(new Uint8Array([1, 2, 3, 4]));
    const v = new DataView(w.buffer);
    expect(new TextDecoder().decode(w.subarray(0, 4))).toBe('RIFF');
    expect(new TextDecoder().decode(w.subarray(36, 40))).toBe('data');
    expect([v.getUint32(4, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([40, 1, 16000, 16, 4]);
    expect([...w.subarray(44)]).toEqual([1, 2, 3, 4]);
  });
});
