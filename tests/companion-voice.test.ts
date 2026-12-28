import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MacVoice } from '../src/core/voice.js';
import { VOICE_MODELS } from '../src/shared/voice-models.js';

describe('voice: the Mac writes it down', () => {
  const setup = (opts: { result?: string; download?: (url: string, to: string, on: (n: number) => void) => Promise<void> } = {}) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-voice-'));
    const calls: string[] = [];
    const ctx = { transcribe: (f: string, o: { language?: string }) => (calls.push(`${path.basename(f)}:${o.language ?? '-'}`), { promise: Promise.resolve({ result: ` ${opts.result ?? 'Run the tests'} `, language: 'en' }) }), release: async () => {} };
    const engine = async () => ({ initWhisper: async () => (calls.push('whisper'), ctx), initParakeet: async () => (calls.push('parakeet'), ctx) });
    const voice = new MacVoice(() => dir, engine, opts.download ?? (async () => {}));
    const have = (model: 'whisper-turbo' | 'parakeet') => writeFileSync(path.join(dir, VOICE_MODELS[model].files.mac!.name), Buffer.alloc(0));
    const audio = () => {
      const f = path.join(dir, `rec-${Math.random()}.wav`);
      writeFileSync(f, 'RIFF');
      return f;
    };
    return { dir, calls, voice, have, audio };
  };

  it('writes down a recording with the model asked for, then deletes it', async () => {
    const { voice, calls, audio, dir } = setup();
    // A model is ready only at its full size: fake that by matching the size check.
    const v = voice as unknown as { ready: (m: string) => Promise<boolean> };
    v.ready = async () => true;
    const a = audio();
    expect(await voice.transcribe(a, { model: 'whisper-turbo', language: 'tr' })).toMatchObject({ text: 'Run the tests', language: 'en' });
    expect(existsSync(a)).toBe(false);
    const b = audio();
    await voice.transcribe(b, { model: 'parakeet', language: 'auto' });
    expect(calls.filter((c) => !c.startsWith('rec-'))).toEqual(['whisper', 'parakeet']);
    // Whisper takes the language; Parakeet tells it itself.
    expect(calls.filter((c) => c.startsWith('rec-')).map((c) => c.split(':')[1])).toEqual(['tr', '-']);
    expect(existsSync(dir)).toBe(true);
    await voice.close();
  });

  it('refuses a language the model does not know, and still deletes the audio', async () => {
    const { voice, audio } = setup();
    const a = audio();
    await expect(voice.transcribe(a, { model: 'parakeet', language: 'tr' })).rejects.toThrow(/doesn’t know that language/);
    expect(existsSync(a)).toBe(false);
    await expect(voice.transcribe(audio(), { model: 'whisper-base', language: 'en' })).rejects.toThrow(/doesn’t run on the Mac/);
  });
});
