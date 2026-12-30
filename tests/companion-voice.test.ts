import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { voiceModelsFor } from '../src/companion/host.js';
import type { TinyAsrSaid } from '../src/core/tinyasr.js';
import { LocalVoice } from '../src/core/voice.js';
import { coerceVoice, resolveVoice, TINYASR_FOLDER, type TinyAsrPin } from '../src/shared/voice-models.js';

/** The computer writes down what was said: the model's files, what it can't write down, and what came before TinyASR. */

const content = (name: string): string => `the model ${name}`;
const pins: TinyAsrPin[] = (['speech', 'language', 'en', 'tr', 'it'] as const).map((what) => ({
  name: `${what}.gz`,
  url: `https://models.test/${what}`,
  bytes: content(what).length,
  sha256: createHash('sha256').update(content(what)).digest('hex'),
  for: what,
}));

function computer(o: { said?: TinyAsrSaid; sends?: (what: string) => string } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-voice-'));
  const voice = new LocalVoice(
    () => dir,
    () => ({ load: async () => {}, write: async () => o.said ?? { text: 'Run the tests', language: 'en' }, close: async () => {} }),
    async (url, to, onBytes) => {
      const body = (o.sends ?? content)(url.split('/').at(-1)!);
      writeFileSync(to, body);
      onBytes(body.length);
    },
    pins,
  );
  const files = (): string[] => readdirSync(path.join(dir, TINYASR_FOLDER)).sort();
  const recording = (): string => {
    const f = path.join(dir, 'recording.wav');
    writeFileSync(f, 'RIFF');
    return f;
  };
  return { dir, voice, files, recording };
}

describe('the computer writes it down', () => {
  it('keeps no file of the model whose hash is wrong, and says so', async () => {
    const { voice, files } = computer({ sends: (what) => (what === 'tr' ? 'xxx xxxxx xx' : content(what)) });
    await voice.prepare();
    await expect.poll(async () => (await voice.status()).models[0]!.error).toMatch(/damaged/);
    expect((await voice.status()).models[0]!.ready).toBe(false);
    expect(files()).toEqual(['en.gz', 'language.gz', 'speech.gz']);
  });

  it('never leaves speech out silently, and deletes the recording either way', async () => {
    const ready = async (said: TinyAsrSaid) => {
      const c = computer({ said });
      await c.voice.prepare();
      await expect.poll(async () => (await c.voice.status()).models[0]!.ready).toBe(true);
      return c;
    };
    const heard = await ready({ text: 'Testleri çalıştır', language: 'tr' });
    const a = heard.recording();
    expect(await heard.voice.transcribe(a, { language: 'auto' })).toMatchObject({ text: 'Testleri çalıştır', language: 'tr' });
    expect(existsSync(a)).toBe(false);
    // A language it was told and doesn't know isn't written down as another one.
    const b = heard.recording();
    expect(await heard.voice.transcribe(b, { language: 'de' })).toMatchObject({ text: '', missed: { language: 'de' } });
    expect(existsSync(b)).toBe(false);
    const other = await ready({ text: '', language: 'de', missed: 'language' });
    expect(await other.voice.transcribe(other.recording(), { language: 'auto' })).toMatchObject({ text: '', missed: { language: 'de' } });
    const lost = await ready({ text: '', language: 'en', missed: 'words' });
    expect((await lost.voice.transcribe(lost.recording(), { language: 'en' })).missed?.why).toBeTruthy();
    const silence = await ready({ text: '' });
    expect(await silence.voice.transcribe(silence.recording(), { language: 'en' })).not.toHaveProperty('missed');
  });

  it('removes Whisper’s and Parakeet’s files only once TinyASR is here, and nothing else', async () => {
    const old = ['ggml-large-v3-turbo-q8_0.bin', 'ggml-parakeet-tdt-0.6b-v3-q8_0.bin.part', 'engine.json'];
    const fill = (dir: string): void => {
      for (const f of [...old, 'mine.bin']) writeFileSync(path.join(dir, f), 'x');
      for (const d of ['gpu', 'claude']) mkdirSync(path.join(dir, d));
    };
    const offline = computer({ sends: () => { throw new Error('offline'); } });
    fill(offline.dir);
    await expect(offline.voice.moveOver()).rejects.toThrow('offline');
    expect(readdirSync(offline.dir)).toEqual(expect.arrayContaining([...old, 'gpu']));
    const online = computer();
    fill(online.dir);
    await online.voice.moveOver();
    expect(readdirSync(online.dir).sort()).toEqual(['claude', 'mine.bin', TINYASR_FOLDER]);
  });
});

describe('a phone from before TinyASR', () => {
  it('sees the models it knows, as ready as TinyASR is; a newer one sees TinyASR', () => {
    const models = [{ model: 'tinyasr' as const, bytes: 7, ready: true }];
    expect(voiceModelsFor(models, { major: 1, minor: 91 })).toEqual([{ model: 'whisper-turbo', bytes: 7, ready: true }, { model: 'parakeet', bytes: 7, ready: true }]);
    expect(voiceModelsFor(models, { major: 1, minor: 92 })).toEqual(models);
  });

  it('its saved voice setting stays where it was, on the phone or the computer, with TinyASR', () => {
    const now = { macVoice: true };
    const where = (saved: object) => resolveVoice(coerceVoice(saved), now);
    for (const saved of [{ preset: 'mac-fast' }, { preset: 'custom', where: 'mac', model: 'parakeet' }, { preset: 'mac' }]) expect(where({ ...saved, language: 'en' })).toEqual({ where: 'mac', model: 'tinyasr', language: 'en' });
    for (const saved of [{ preset: 'quick' }, { preset: 'best-phone' }, { preset: 'custom', where: 'phone', model: 'whisper-base' }]) expect(where({ ...saved, language: 'tr' })).toEqual({ where: 'phone', model: 'tinyasr', language: 'tr' });
  });
});
