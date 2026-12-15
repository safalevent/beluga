import { describe, expect, it } from 'vitest';
import path from 'node:path';
import type { AccountStatus, SignedIn } from '../src/account/views.js';
import { type AccountLink, listAccounts, saveAccount, signIn, signOut, switchAccount } from '../src/cli/account.js';
import type { Io } from '../src/cli/io.js';
import { parseCommand } from '../src/cli/args.js';

const NOW = 1_800_000_000_000;
const SECRET = 'tide whale harbour lantern';

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } as unknown as Io;
  return { io, out, err, all: () => [...out, ...err].join('') };
}

/** The daemon's account.* as a fake: two accounts kept, Kayra signed in, one locked file. */
function fakeLink() {
  const calls: unknown[][] = [];
  let st: AccountStatus = {
    signedIn: true,
    peerId: 'kayra0000000000000000000000000000',
    name: 'Kayra',
    accounts: [
      { peerId: 'kayra0000000000000000000000000000', name: 'Kayra', lastUsed: NOW, active: true },
      { peerId: 'work00000000000000000000000000000', name: 'Kayra at Ratel', lastUsed: NOW - 3 * 86_400_000, active: false },
    ],
  };
  const use = (peerId: string, from: SignedIn['from']): SignedIn => {
    const a = st.accounts.find((x) => x.peerId === peerId)!;
    st = { ...st, signedIn: true, peerId, name: a.name, accounts: st.accounts.map((x) => ({ ...x, active: x.peerId === peerId })) };
    return { ...st, from };
  };
  const link: AccountLink = {
    status: async () => st,
    save: async (file, passphrase) => {
      calls.push(['save', file, passphrase]);
      st = { ...st, saved: NOW };
      return { path: file, status: st };
    },
    signOut: async () => {
      calls.push(['signOut']);
      st = { ...st, signedIn: false, accounts: st.accounts.map((x) => ({ ...x, active: false })) };
      return st;
    },
    signIn: async (from) => {
      calls.push(['signIn', from]);
      if ('peerId' in from) return use(from.peerId, 'kept');
      if (from.path.endsWith('locked.beluga-account') && from.passphrase !== SECRET) throw new Error(from.passphrase ? "That passphrase doesn't open this account file." : 'This account file is locked with a passphrase. Enter the passphrase to open it.');
      return { ...use('kayra0000000000000000000000000000', 'file'), said: 'This computer is one more device of yours. Your account stays on Mac mini, and this one shows it from there.' };
    },
    switchTo: async (peerId) => {
      calls.push(['switch', peerId]);
      return use(peerId, 'kept');
    },
  };
  return { link, calls };
}

describe('beluga account (BLG-1348)', () => {
  it('parses each form, and never takes a passphrase as a value', () => {
    expect(parseCommand(['account']).name).toBe('account');
    expect(parseCommand(['account', 'save', 'k.beluga-account', '--passphrase']).flags.passphrase).toBe(true);
    expect(parseCommand(['account', 'sign-in', '--file', 'k.beluga-account']).flags.file).toBe('k.beluga-account');
    expect(() => parseCommand(['account', 'save', 'k', '--passphrase=hunter2'])).toThrow();
  });

  it('lists who is signed in and the accounts kept here', async () => {
    const { link } = fakeLink();
    const t = io();
    await listAccounts(link, t.io, NOW);
    expect(t.all()).toMatch(/Signed in as Kayra, never saved to an account file\./);
    expect(t.all()).toMatch(/Kayra at Ratel {2}last used 3 days ago/);
  });

  it('saves to the path as typed, the passphrase asked twice with echo off, and never printed', async () => {
    const { link, calls } = fakeLink();
    const asked: string[] = [];
    const t = io();
    const code = await saveAccount(link, 'backups/k.beluga-account', { passphrase: true, cwd: '/home/kayra', secret: async (q) => (asked.push(q), SECRET) }, t.io);
    expect(code).toBe(0);
    expect(asked).toHaveLength(2);
    const saved = path.resolve('/home/kayra', 'backups/k.beluga-account');
    expect(calls).toEqual([['save', saved, SECRET]]);
    expect(t.all()).toContain(`Saved your account to ${saved}, locked with your passphrase.`);
    expect(t.all()).toMatch(/anyone who has it is you/);
    expect(t.all()).not.toContain(SECRET);
  });

  it('refuses two passphrases that differ, and saves nothing', async () => {
    const { link, calls } = fakeLink();
    const typed = [SECRET, 'something else'];
    const t = io();
    expect(await saveAccount(link, '/tmp/k', { passphrase: true, secret: async () => typed.shift()! }, t.io)).toBe(1);
    expect(calls).toEqual([]);
    expect(t.all()).toMatch(/differ: nothing was saved/);
    expect(t.all()).not.toContain(SECRET);
  });

  it('signs out, warning when no file was ever saved, and says how to come back', async () => {
    const { link } = fakeLink();
    const t = io();
    await signOut(link, t.io);
    expect(t.err.join('')).toMatch(/never saved an account file/);
    expect(t.out.join('')).toMatch(/Signed out of Kayra\. It is kept on this computer.*`beluga account sign-in Kayra`/);
    const again = io();
    await signOut(link, again.io);
    expect(again.all()).toBe('Already signed out.\n');
  });

  it('signs in by name, and with a locked file asks for the passphrase without printing it', async () => {
    const { link, calls } = fakeLink();
    await signOut(link, io().io);
    const t = io();
    expect(await signIn(link, { name: 'kayra at ratel' }, { secret: async () => '' }, t.io)).toBe(0);
    expect(t.all()).toBe('Signed in as Kayra at Ratel.\n');
    await signOut(link, io().io);
    const f = io();
    const asked: string[] = [];
    expect(await signIn(link, { file: 'locked.beluga-account' }, { cwd: '/srv', secret: async (q) => (asked.push(q), SECRET) }, f.io)).toBe(0);
    expect(asked).toEqual(['Passphrase: ']);
    expect(calls.at(-1)).toEqual(['signIn', { path: path.resolve('/srv', 'locked.beluga-account'), passphrase: SECRET }]);
    expect(f.all()).toMatch(/Signed in as Kayra with the account file\. This computer is one more device of yours/);
    expect(f.all()).not.toContain(SECRET);
  });

  it('switches by name, and says plainly when the name matches none', async () => {
    const { link } = fakeLink();
    const t = io();
    expect(await switchAccount(link, 'Kayra at Ratel', t.io)).toBe(0);
    expect(t.all()).toBe('Switched to Kayra at Ratel.\n');
    const none = io();
    expect(await switchAccount(link, 'Nobody', none.io)).toBe(1);
    expect(none.all()).toMatch(/No account called Nobody is kept here/);
  });
});
