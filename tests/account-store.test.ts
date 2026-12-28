import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parkedDir } from '../src/account/paths.js';
import { type Crash, accountInPlace, forgetAccount, isParked, listAccounts, parkAccount, recoverAccountMove, restoreAccount } from '../src/account/store.js';

const PEER = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const OTHER = 'zyxwvutsrqponmlkjihgfedcba987654';

let home: string;

function put(rel: string, data: string): void {
  const file = path.join(home, ...rel.split('/'));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/** Every file under ~/.beluga but the accounts folder, by path. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    const abs = path.join(home, rel);
    if (statSync(abs).isDirectory()) {
      for (const n of readdirSync(abs)) if (!(rel === '' && n === 'accounts')) walk(rel ? `${rel}/${n}` : n);
    } else out[rel] = readFileSync(abs, 'utf8');
  };
  walk('');
  return out;
}

const deviceFiles = (s: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(s).filter(([k]) => ['projects.json', 'device-key.json', 'board/BLG.json', 'worktrees/a/README.md'].includes(k)));
const settings = (): Record<string, unknown> => JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'beluga-acct-'));
  // The account.
  put('identity.json', '{"privateKey":"-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n"}\n');
  put('identity-standby.json', '{"privateKey":"standby"}\n');
  put('friends.json', '{"friends":[{"peerId":"f1","trust":"full"}]}');
  put('dms/f1/2026-12.jsonl', '{"text":"hi"}\n');
  put('groups/g1/log.jsonl', '{"x":1}\n');
  put('avatars/index.json', '{"mine":"aa"}');
  put('device-set.json', '{"owner":{"peerId":"x"}}');
  put('devices.json', '[]');
  put('machines.json', '[]');
  put('cache/computer-state/abc.json', '{}');
  put('friends-mirror.json', '{}');
  put('always-on.json', '{}');
  put('settings-sync.json', '{}');
  // The device's.
  put('projects.json', '[{"name":"beluga"}]');
  put('device-key.json', '{"k":"device"}');
  put('board/BLG.json', '{"tasks":[]}');
  put('worktrees/a/README.md', 'hello');
  writeFileSync(path.join(home, 'settings.json'), `${JSON.stringify({ name: 'kayra', displayName: 'Kayra', people: { f1: 'full' }, theme: 'dark', defaultAgent: 'claude' }, null, 2)}\n`);
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const info = { peerId: PEER, name: 'Kayra', avatar: { data: new Uint8Array([1, 2, 3]), ext: 'png' } };

describe('accounts kept on this device (BLG-1344)', () => {
  it('park then restore leaves every account file identical and every device file untouched', () => {
    const before = snapshot();
    parkAccount(home, info);
    const out = snapshot();
    expect(accountInPlace(home)).toBe(false);
    expect(Object.keys(out).sort()).toEqual(['board/BLG.json', 'device-key.json', 'projects.json', 'settings.json', 'worktrees/a/README.md']);
    expect(deviceFiles(out)).toEqual(deviceFiles(before));
    expect(settings()).toEqual({ theme: 'dark', defaultAgent: 'claude' });

    restoreAccount(home, PEER);
    const back = snapshot();
    const { 'settings.json': s1, ...rest1 } = back;
    const { 'settings.json': s0, ...rest0 } = before;
    expect(rest1).toEqual(rest0);
    expect(JSON.parse(s1 ?? '')).toEqual(JSON.parse(s0 ?? ''));
    expect(isParked(home, PEER)).toBe(false);
  });

  it.runIf(process.platform === 'win32')('a save that waited beside a held file goes with its account, and is never read as the next one’s', () => {
    utimesSync(path.join(home, 'friends.json'), 1, 1);
    put('friends.json.next', '{"friends":["newest"]}');
    parkAccount(home, info);
    expect(readFileSync(path.join(parkedDir(home, PEER), 'friends.json'), 'utf8')).toContain('newest');
    expect(readdirSync(home).filter((f) => f.startsWith('friends.json'))).toEqual([]);
  });

  it('keeps parked folders 0700 and files 0600', () => {
    if (process.platform === 'win32') return;
    parkAccount(home, info);
    const dir = parkedDir(home, PEER);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'dms')).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'friends.json')).mode & 0o777).toBe(0o600);
  });

  describe('a crash halfway is recovered at next start to one whole state', () => {
    const steps = ['copied', 'journal', 'half-moved', 'committed'] as const;
    const crashAt =
      (at: string): Crash =>
      (step) => {
        if (step === at) throw new Error(`crash at ${step}`);
      };

    it.each(steps)('park stopped at %s', (step) => {
      const before = snapshot();
      expect(() => parkAccount(home, info, crashAt(step))).toThrow(/crash/);
      const done = recoverAccountMove(home);
      const now = snapshot();
      if (step === 'copied') {
        expect(done).toBe('dropped');
        expect(now).toEqual(before);
        expect(isParked(home, PEER)).toBe(false);
      } else {
        expect(done).toBe('finished');
        expect(accountInPlace(home)).toBe(false);
        expect(isParked(home, PEER)).toBe(true);
        expect(deviceFiles(now)).toEqual(deviceFiles(before));
        restoreAccount(home, PEER);
        expect(deviceFiles(snapshot())).toEqual(deviceFiles(before));
        expect(snapshot()['dms/f1/2026-12.jsonl']).toBe(before['dms/f1/2026-12.jsonl']);
      }
    });

    it.each(steps)('restore stopped at %s', (step) => {
      const before = snapshot();
      parkAccount(home, info);
      const out = snapshot();
      expect(() => restoreAccount(home, PEER, crashAt(step))).toThrow(/crash/);
      const done = recoverAccountMove(home);
      if (step === 'copied') {
        expect(done).toBe('dropped');
        expect(snapshot()).toEqual(out);
        expect(isParked(home, PEER)).toBe(true);
      } else {
        expect(done).toBe('finished');
        const { 'settings.json': s1, ...rest1 } = snapshot();
        const { 'settings.json': s0, ...rest0 } = before;
        expect(rest1).toEqual(rest0);
        expect(JSON.parse(s1 ?? '')).toEqual(JSON.parse(s0 ?? ''));
        expect(listAccounts(home).active).toBe(PEER);
      }
    });
  });

  it('the remembered list survives sign out and names each account without opening its files', () => {
    parkAccount(home, info);
    // Its files can't be read: the list still names it.
    rmSync(path.join(parkedDir(home, PEER), 'identity.json'));
    const list = listAccounts(home);
    expect(list.active).toBeNull();
    expect(list.accounts).toEqual([expect.objectContaining({ peerId: PEER, name: 'Kayra', avatar: `${PEER}.png` })]);
    expect(readFileSync(path.join(home, 'accounts', 'avatars', `${PEER}.png`))).toEqual(Buffer.from([1, 2, 3]));
    // A damaged parked copy is refused, and nothing changes.
    expect(() => restoreAccount(home, PEER)).toThrow(/damaged/);
    expect(accountInPlace(home)).toBe(false);
  });

  it('keeps two accounts apart, most recent first, and forgets one', () => {
    parkAccount(home, info);
    put('identity.json', '{"privateKey":"other"}');
    put('friends.json', '{"friends":[{"peerId":"f2"}]}');
    parkAccount(home, { peerId: OTHER, name: 'Work' });
    expect(listAccounts(home).accounts.map((a) => a.name)).toEqual(['Work', 'Kayra']);
    restoreAccount(home, PEER);
    expect(readFileSync(path.join(home, 'friends.json'), 'utf8')).toContain('"f1"');
    expect(listAccounts(home).active).toBe(PEER);
    expect(() => forgetAccount(home, PEER)).toThrow(/Sign out/);
    forgetAccount(home, OTHER);
    expect(isParked(home, OTHER)).toBe(false);
    expect(listAccounts(home).accounts.map((a) => a.name)).toEqual(['Kayra']);
  });

  it('refuses to restore over an account in place, and to park nothing', () => {
    parkAccount(home, info);
    put('identity.json', '{"privateKey":"fresh"}');
    expect(() => restoreAccount(home, PEER)).toThrow(/Sign out first/);
    rmSync(path.join(home, 'identity.json'));
    expect(() => parkAccount(home, info)).toThrow(/No account/);
    expect(() => restoreAccount(home, '../../etc')).toThrow();
  });
});
