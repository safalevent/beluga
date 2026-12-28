import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NotifySettings, loadSettings } from '../src/core/settings.js';
import { DEFAULT_SOUND, NO_SOUND, coercePerKind, coerceSound } from '../src/shared/notify-sound.js';

/** Which sound a notification makes (Settings › Notifications), and what became of the old on/off switch. */

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'klaud-sound-')), 'settings.json');
const coin = { kind: 'chip', id: 'coin' } as const;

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
});
