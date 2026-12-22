import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, type Prefs } from '../src/core/store.js';
import { runOnHere } from '../src/machines/run-on.js';
import { SettingsSync } from '../src/machines/sync.js';

/** Run New Work On means here on a computer (BLG-836): synced as you chose it, read where it applies. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-runon-'));
  dirs.push(d);
  return d;
};

const MINI = '0123456789abcdef';
const AWS = 'fedcba9876543210';
const app = { role: 'app' as const, id: 'aaaaaaaaaaaaaaaa', computers: [MINI, AWS] };

describe('runOnHere', () => {
  it('on a computer, it always means here', () => {
    const computer = { role: 'computer' as const, id: MINI, computers: [] };
    for (const v of ['here', 'best', MINI, AWS, '1111111111111111']) expect(runOnHere(v, computer)).toBe('here');
  });

  it('on any device, naming itself or a computer it doesn’t know means here', () => {
    expect(runOnHere(app.id, app)).toBe('here');
    expect(runOnHere('1111111111111111', app)).toBe('here');
    expect(runOnHere(MINI, { ...app, id: MINI })).toBe('here');
  });
});

describe('this device as Run New Work On reads it', () => {
  it('Run New Work On is each device’s own: a synced pick from another device changes nothing here (BLG-1426)', () => {
    const dir = tmp();
    let prefs: Prefs = { ...DEFAULT_PREFS };
    const listeners = new Set<() => void>();
    const sync = new SettingsSync({
      file: path.join(dir, 'settings-sync.json'),
      prefs: () => prefs,
      watch: (l) => (listeners.add(l), () => void listeners.delete(l)),
      apply: (patch) => {
        prefs = { ...prefs, ...(patch as Partial<Prefs>) };
        for (const l of [...listeners]) l();
      },
    });
    sync.start({ self: () => ({ id: MINI, name: 'mini' }), push: () => undefined });
    sync.merge({ id: app.id, name: 'MacBook', role: 'app' }, { entries: { runOn: { at: Date.now() + 1000, by: app.id, name: 'MacBook', value: MINI } } }, false);
    // Your Mac may send to the PC while the PC sends to the Mac: another device's pick never lands here.
    expect(prefs.runOn).toBe(DEFAULT_PREFS.runOn);
    expect(sync.frame({ id: app.id }, false).entries.runOn).toBeUndefined();
    sync.stop();
  });
});
