import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NotifySettings, loadSettings, saveSettings } from '../src/core/settings.js';
import {
  DEFAULT_SOUND,
  NO_SOUND,
  coercePerKind,
  coerceSound,
  soundFor,
} from '../src/shared/notify-sound.js';

/** Which sound a notification makes (Settings › Notifications), and what became of the old on/off switch. */

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'klaud-sound-')), 'settings.json');
const coin = { kind: 'chip', id: 'coin' } as const;
const purr = { kind: 'mac', id: 'Purr' } as const;

describe('the sound setting', () => {
  it('reads the old on/off switch: on is the default sound, off is none', () => {
    expect(NotifySettings.parse({ sound: true }).sound).toEqual(DEFAULT_SOUND);
    expect(NotifySettings.parse({ sound: false }).sound).toEqual(NO_SOUND);
    expect(NotifySettings.parse({}).sound).toEqual(DEFAULT_SOUND);
    expect(NotifySettings.parse({}).perKind).toBeNull();
    expect(NotifySettings.parse({}).soundVolume).toBe(0.7);
  });

  it('migrates an old settings file without losing anything else', () => {
    const file = tmpFile();
    writeFileSync(file, JSON.stringify({ name: 'kay', notify: { desktop: true, sound: false, done: false, onlyAway: true } }));
    const s = loadSettings(file);
    expect(s.name).toBe('kay');
    expect(s.notify).toMatchObject({ sound: NO_SOUND, done: false, onlyAway: true, perKind: null, madeSounds: [] });
  });

  it('turns an unreadable sound into the default rather than dropping your notification settings', () => {
    expect(coerceSound({ kind: 'mac', id: 'NotARealSound' })).toEqual(DEFAULT_SOUND);
    expect(coerceSound({ kind: 'gen', seed: -1 })).toEqual(DEFAULT_SOUND);
    expect(coerceSound('loud')).toEqual(DEFAULT_SOUND);
    const parsed = NotifySettings.parse({ sound: { kind: 'chip', id: 'nope' }, done: false, perKind: { done: coin, people: { kind: 'x' }, other: coin } });
    expect(parsed.sound).toEqual(DEFAULT_SOUND);
    expect(parsed.done).toBe(false);
    expect(parsed.perKind).toEqual({ done: coin });
    expect(coercePerKind('x')).toBeNull();
  });

  it('saves and reads back every kind of sound', () => {
    const file = tmpFile();
    const gen = { kind: 'gen', seed: 0xdeadbeef } as const;
    saveSettings({ notify: NotifySettings.parse({ sound: coin, soundVolume: 0.4, perKind: { needsYou: purr, done: gen }, madeSounds: [0xdeadbeef] }) }, file);
    expect(loadSettings(file).notify).toMatchObject({ sound: coin, soundVolume: 0.4, perKind: { needsYou: purr, done: gen }, madeSounds: [0xdeadbeef] });
    expect(() => NotifySettings.parse({ soundVolume: 2 })).toThrow();
  });
});

describe('per-kind sounds', () => {
  const prefs = { sound: coin, perKind: { needsYou: purr, people: NO_SOUND } };

  it('use the same sound for all unless a kind has its own', () => {
    expect(soundFor({ sound: coin, perKind: null }, 'needsYou')).toEqual(coin);
    expect(soundFor(prefs, 'needsYou')).toEqual(purr);
    expect(soundFor(prefs, 'people')).toEqual(NO_SOUND);
    expect(soundFor(prefs, 'mentions')).toEqual(coin);
    // An old boolean still works wherever it turns up.
    expect(soundFor({ sound: false }, 'done')).toEqual(NO_SOUND);
  });
});
