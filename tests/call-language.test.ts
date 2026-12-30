import { describe, expect, it } from 'vitest';
import { callLanguage, countPhrase } from '../src/shared/call-language.js';
import { parseStage } from '../src/shared/calls.js';
import { pickScribe } from '../src/shared/scribe-plan.js';
import { Scribe } from '../packages/mac/src/call/scribe.js';

describe('a call settles on one language (BLG-738)', () => {
  it('a short phrase guessed as Russian doesn’t make a Turkish call Russian', () => {
    let kayra = countPhrase({}, 'tr', 4);
    kayra = countPhrase(kayra, 'tr', 3);
    let berca = countPhrase({}, 'tr', 2.5);
    berca = countPhrase(berca, 'ru', 1.8);
    expect(callLanguage([kayra, berca])).toBe('tr');
  });
});

describe('the best model in the call writes the notes (BLG-738)', () => {
  it('Macs say which models they have and what they heard; a phrase says its language', () => {
    expect(parseStage('{"k":"scribe","by":"a","ready":true,"backlog":0,"models":["whisper-turbo","nope"],"langs":{"tr":9.5,"zz-top":3}}')).toMatchObject({ models: ['whisper-turbo'], langs: { tr: 9.5 } });
    expect(parseStage('{"k":"clip","by":"a","id":"p1","part":0,"parts":1,"seconds":2,"b64":"AAAA","lang":"tr"}')).toMatchObject({ lang: 'tr' });
    expect(parseStage('{"k":"clip","by":"a","id":"p1","part":0,"parts":1,"seconds":2,"b64":"AAAA","lang":"<script>"}')).not.toHaveProperty('lang');
    expect(parseStage('{"k":"clip-text","by":"a","id":"p1","text":"merhaba","lang":"tr"}')).toMatchObject({ lang: 'tr' });
  });
});

describe('a call with TinyASR (BLG-1936)', () => {
  const tiny = { by: 'a', ready: true, backlog: 0, models: ['tinyasr'] as const };

  it('a language it doesn’t know goes to an older Beluga’s Whisper, else to nobody', () => {
    expect(pickScribe('a', [tiny], 3, 'tr')).toBe('a');
    expect(pickScribe('a', [tiny], 3, 'de')).toBeUndefined();
    expect(pickScribe('a', [tiny, { ...tiny, by: 'b', models: ['whisper-turbo'] }], 3, 'de')).toBe('b');
  });

  it('the notes say what you said in a language nobody can write down, once for a stretch of it', async () => {
    const answers = [{ text: 'Hello', language: 'en', ms: 1 }];
    const client = { api: { voice: { transcribe: async () => answers.shift() ?? { text: '', ms: 1, missed: { why: 'German', language: 'de' } } } } };
    const hooks = { route: (_s: number, lang: string) => (lang === 'de' ? undefined : 'me'), delegate: async () => undefined, giveBack: () => undefined, heard: () => [] };
    const scribe = new Scribe(client as never, hooks, ['tinyasr']);
    const say = (id: string, at: number) => (scribe as unknown as { send(c: object): void }).send({ id, at, seconds: 5, wav: '', lang: 'auto', queued: at });
    for (let i = 0; i < 4; i++) say(`p${i}`, i);
    const notes = await scribe.finish();
    // What was written down before stays, and a language nobody can write down never becomes the call's.
    expect(notes.map((n) => n.text)).toEqual(['Hello', expect.stringContaining('German')]);
    expect(scribe.language()).toBeUndefined();
    expect(scribe.unwritable).toBe('de');
  });
});
