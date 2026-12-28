import { describe, expect, it } from 'vitest';
import { callLanguage, countPhrase } from '../src/shared/call-language.js';
import { parseStage } from '../src/shared/calls.js';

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
