import { describe, expect, it } from 'vitest';
import { NO_SOUND } from '../src/shared/notify-sound.js';
import { CHIP_CHOICES, MAC_CHOICES, choiceFromKey, choiceKey } from '../packages/mac/src/lib/sounds/catalog.js';
import { encodeWav } from '../packages/mac/src/lib/sounds/wav.js';

/**
 * The Mac app's notification sounds (packages/mac/src/lib/sounds): made from notes, the same
 * every time, short, never clipping, soft at the edges, and saved as files macOS can play.
 * (Writing them to ~/Library/Sounds is tested in the app shell: src-tauri/src/sounds.rs.)
 */

describe('WAV files', () => {
  it('are 16-bit mono PCM with a correct header', () => {
    const x = new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]);
    const wav = encodeWav(x, 22_050);
    const v = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.slice(at, at + 4));
    expect(wav.length).toBe(44 + x.length * 2);
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(v.getUint32(4, true)).toBe(wav.length - 8);
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(22_050);
    expect(v.getUint32(28, true)).toBe(44_100);
    expect(v.getUint16(34, true)).toBe(16);
    expect(v.getUint32(40, true)).toBe(x.length * 2);
    const samples = Array.from({ length: x.length }, (_, i) => v.getInt16(44 + i * 2, true));
    // Clamped at full scale.
    expect(samples).toEqual([0, 16384, -16384, 32767, -32768, 32767, -32768]);
  });
});

describe('the sound catalog', () => {
  const gen = { kind: 'gen', seed: 0xa1b2c3 } as const;

  it('round-trips choices through keys', () => {
    for (const c of [...CHIP_CHOICES, ...MAC_CHOICES, gen, NO_SOUND]) expect(choiceFromKey(choiceKey(c))).toEqual(c);
    expect(choiceFromKey('mac:Nope')).toBeNull();
    expect(choiceFromKey('gen:abc')).toBeNull();
  });
});
