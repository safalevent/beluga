import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountEngine, attachAccount, signedOutAtStart, signedOutNow } from '../src/account/engine.js';
import { AccountFileError } from '../src/account/file.js';
import { swappableIdentity } from '../src/core/identity.js';
import { generateIdentity, type Identity, identityPem } from '../src/net/crypto.js';

const FAST = { N: 2 ** 12, r: 8, p: 1 };
const homes: string[] = [];

/** A ~/.beluga with an account in it (identity, friends, trust levels, chats, a device set) and the device's own files. */
function homeWith(me: Identity, friend: string): string {
  const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-eng-'));
  homes.push(home);
  const put = (rel: string, data: string): void => {
    const file = path.join(home, ...rel.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  put('identity.json', `${JSON.stringify({ privateKey: identityPem(me) })}\n`);
  put('friends.json', JSON.stringify({ friends: [{ peerId: friend, name: friend }] }));
  put(`dms/${friend}/2026-12.jsonl`, `{"from":"${friend}","text":"see you"}\n`);
  put('device-set.json', JSON.stringify({ v: 1, forgotten: [], roster: { v: 1, owner: me.peerId, ownerKey: me.publicKey, seq: 2, issuedAt: 1, devices: [], forgotten: [], sig: 'c2ln' } }));
  put('settings.json', JSON.stringify({ name: 'kayra', displayName: `Kayra ${friend}`, people: { [friend]: { name: friend, trust: 'full' } }, theme: 'dark' }));
  put('projects.json', '[{"name":"beluga"}]');
  put('worktrees/a/notes.md', 'local work');
  return home;
}

function snapshot(home: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    const abs = path.join(home, rel);
    if (statSync(abs).isDirectory()) for (const n of readdirSync(abs)) walk(rel ? `${rel}/${n}` : n);
    else out[rel] = readFileSync(abs, 'utf8');
  };
  walk('');
  return out;
}

function engineFor(home: string, me: Identity) {
  const you = swappableIdentity(me);
  const calls: string[] = [];
  const settings = (): Record<string, string | undefined> => {
    try {
      return JSON.parse(readFileSync(path.join(home, 'settings.json'), 'utf8')) as Record<string, string | undefined>;
    } catch {
      return {};
    }
  };
  const engine = new AccountEngine({
    home,
    you,
    scrypt: FAST,
    name: () => settings().displayName,
    stopAccount: async () => void calls.push(`stop ${you.current().peerId}`),
    startAccount: async () => void calls.push(`start ${you.current().peerId}`),
  });
  return { engine, you, calls, settings };
}

const read = (home: string, rel: string): string => readFileSync(path.join(home, ...rel.split('/')), 'utf8');

afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

describe('sign out, sign in and switch while Beluga runs (BLG-1345)', () => {
  it('sign out then sign in ends with the same identity, friends, trust levels, chats and device set, no restart', async () => {
    const me = generateIdentity();
    const home = homeWith(me, 'friend-a');
    const before = snapshot(home);
    const { engine, you, calls, settings } = engineFor(home, me);
    const session = {};
    attachAccount(session, engine);

    const out = await engine.signOut();
    expect(out.signedIn).toBe(false);
    expect(signedOutNow(session)).toBe(true);
    expect(out.accounts).toEqual([expect.objectContaining({ peerId: me.peerId, name: 'Kayra friend-a', active: false })]);

    const back = await engine.signIn({ peerId: me.peerId });
    expect(back).toMatchObject({ signedIn: true, peerId: me.peerId, from: 'kept' });
    expect(you.current().peerId).toBe(me.peerId);
    expect(calls).toEqual([`stop ${me.peerId}`, `start ${me.peerId}`]);
    const after = snapshot(home);
    for (const rel of ['identity.json', 'friends.json', 'dms/friend-a/2026-12.jsonl', 'device-set.json', 'projects.json', 'worktrees/a/notes.md']) expect(after[rel], rel).toBe(before[rel]);
    expect(settings()).toEqual(JSON.parse(before['settings.json'] ?? ''));
    expect(signedOutNow(session)).toBe(false);
  });

  it('signed out, nothing of the account is in place, its parts stay stopped, and local work is untouched', async () => {
    const me = generateIdentity();
    const home = homeWith(me, 'friend-a');
    const { engine, you, calls } = engineFor(home, me);
    await engine.signOut();
    expect(calls).toEqual([`stop ${me.peerId}`]);
    expect(you.current().peerId).not.toBe(me.peerId);
    expect(signedOutAtStart(home)).toBe(true);
    const files = Object.keys(snapshot(home)).filter((k) => !k.startsWith('accounts/'));
    expect(files.sort()).toEqual(['projects.json', 'settings.json', 'worktrees/a/notes.md']);
    expect(JSON.parse(read(home, 'settings.json'))).toEqual({ theme: 'dark' });
    await expect(engine.signOut()).resolves.toMatchObject({ signedIn: false });
    expect(calls).toHaveLength(1);
  });

  it('saves a file, and signs in with it on another install with everything as before', async () => {
    const me = generateIdentity();
    const home = homeWith(me, 'friend-a');
    const { engine } = engineFor(home, me);
    const file = engine.save('a passphrase');
    expect(engine.status().saved).toBeGreaterThan(0);

    const other = mkdtempSync(path.join(os.tmpdir(), 'beluga-eng-'));
    homes.push(other);
    writeFileSync(path.join(other, 'projects.json'), '[{"name":"elsewhere"}]');
    const there = engineFor(other, generateIdentity());
    await expect(there.engine.signIn({ file })).rejects.toMatchObject({ problem: 'needs-passphrase' });
    const done = await there.engine.signIn({ file, passphrase: 'a passphrase' });
    expect(done).toMatchObject({ signedIn: true, peerId: me.peerId, from: 'file' });
    expect(there.you.current().peerId).toBe(me.peerId);
    for (const rel of ['identity.json', 'friends.json', 'dms/friend-a/2026-12.jsonl']) expect(read(other, rel)).toBe(read(home, rel));
    expect(JSON.parse(read(other, 'device-set.json')).roster.owner).toBe(me.peerId);
    expect(JSON.parse(read(other, 'settings.json'))).toMatchObject({ people: { 'friend-a': { name: 'friend-a', trust: 'full' } }, displayName: 'Kayra friend-a' });
    expect(read(other, 'projects.json')).toContain('elsewhere');
  });

  it('refuses a changed account file, and nothing on the device changes', async () => {
    const me = generateIdentity();
    const file = engineFor(homeWith(me, 'friend-a'), me).engine.save();
    const otherMe = generateIdentity();
    const home = homeWith(otherMe, 'friend-b');
    const { engine, calls } = engineFor(home, otherMe);
    await engine.signOut();
    const before = snapshot(home);
    const bad = Buffer.from(file);
    bad[bad.length - 50] = (bad[bad.length - 50] ?? 0) ^ 0xff;
    const err = await engine.signIn({ file: bad }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccountFileError);
    expect((err as AccountFileError).problem).toBe('changed');
    expect(snapshot(home)).toEqual(before);
    expect(calls).toEqual([`stop ${otherMe.peerId}`]);
  });

  it('switching between two accounts keeps each one’s friends and devices apart', async () => {
    const a = generateIdentity();
    const b = generateIdentity();
    const fileB = engineFor(homeWith(b, 'friend-b'), b).engine.save();
    const home = homeWith(a, 'friend-a');
    const { engine, you } = engineFor(home, a);

    await expect(engine.signIn({ file: fileB })).rejects.toThrow(/Sign out first/);
    await engine.signOut();
    await engine.signIn({ file: fileB });
    expect(you.current().peerId).toBe(b.peerId);
    expect(read(home, 'friends.json')).toContain('friend-b');
    expect(read(home, 'friends.json')).not.toContain('friend-a');
    expect(JSON.parse(read(home, 'device-set.json')).roster.owner).toBe(b.peerId);

    await engine.switchTo(a.peerId);
    expect(you.current().peerId).toBe(a.peerId);
    expect(read(home, 'friends.json')).toContain('friend-a');
    expect(JSON.parse(read(home, 'device-set.json')).roster.owner).toBe(a.peerId);
    expect(JSON.parse(read(home, 'settings.json')).people).toEqual({ 'friend-a': { name: 'friend-a', trust: 'full' } });

    await engine.switchTo(b.peerId);
    expect(read(home, 'friends.json')).toContain('friend-b');
    expect(JSON.parse(read(home, 'settings.json')).people).toEqual({ 'friend-b': { name: 'friend-b', trust: 'full' } });
    expect(engine.status().accounts.map((x) => [x.peerId, x.active])).toEqual([
      [b.peerId, true],
      [a.peerId, false],
    ]);

    expect(() => engine.forget(b.peerId)).toThrow(/Sign out/);
    expect(engine.forget(a.peerId).accounts.map((x) => x.peerId)).toEqual([b.peerId]);
    await expect(engine.switchTo(a.peerId)).rejects.toThrow(/not kept/);
    expect(you.current().peerId).toBe(b.peerId);
  });

  it('at first run, a file replaces the new install’s own untouched account', async () => {
    const me = generateIdentity();
    const file = engineFor(homeWith(me, 'friend-a'), me).engine.save();
    const fresh = generateIdentity();
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-eng-'));
    homes.push(home);
    writeFileSync(path.join(home, 'identity.json'), `${JSON.stringify({ privateKey: identityPem(fresh) })}\n`);
    const { engine, you } = engineFor(home, fresh);
    await expect(engine.signIn({ file })).resolves.toMatchObject({ signedIn: true, peerId: me.peerId, from: 'file' });
    expect(you.current().peerId).toBe(me.peerId);
    expect(engine.status().accounts.map((a) => a.peerId)).toEqual([me.peerId]);
  });
});
