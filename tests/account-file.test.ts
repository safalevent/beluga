import { createHash, randomBytes, sign } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AccountContents, AccountFileError, type AccountFileProblem, packBody, readAccountFile, readAccountHeader, sealAccount, writeAccountFile } from '../src/account/file.js';
import { accountPathSegments, unportableReason } from '../src/account/portable-path.js';
import { generateIdentity, type Identity, identityPem } from '../src/net/crypto.js';

const FAST = { N: 2 ** 12, r: 8, p: 1 };
const text = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'utf8'));

function contentsFor(me: Identity, extra: AccountContents['files'] = []): AccountContents {
  return {
    savedAt: 1_765_000_000_000,
    settings: { name: 'kayra', displayName: 'Kayra' },
    roster: { v: 1, owner: me.peerId, ownerKey: me.publicKey, seq: 3, issuedAt: 1_765_000_000_000, devices: [], forgotten: [], sig: 'c2ln' },
    files: [
      { path: 'identity.json', data: text(`${JSON.stringify({ privateKey: identityPem(me) })}\n`) },
      { path: 'friends.json', data: text('{"friends":[{"peerId":"abc","trust":"trusted"}]}') },
      { path: 'dms/abc/2026-12.jsonl', data: text('{"text":"héllo"}\n') },
      { path: 'groups/g1/log.jsonl', data: new Uint8Array(0) },
      { path: 'avatars/abc.png', data: new Uint8Array(randomBytes(4096)) },
      ...extra,
    ],
  };
}

function refusedWith(fn: () => unknown): AccountFileProblem {
  try {
    fn();
  } catch (err) {
    if (err instanceof AccountFileError) return err.problem;
    throw err;
  }
  throw new Error('was not refused');
}

function expectSame(got: AccountContents, want: AccountContents): void {
  expect(got.files.map((f) => f.path)).toEqual(want.files.map((f) => f.path));
  got.files.forEach((f, i) => expect(Buffer.from(f.data).equals(Buffer.from(want.files[i]?.data ?? []))).toBe(true));
  expect(got.settings).toEqual(want.settings);
  expect(got.roster).toEqual(want.roster);
  expect(got.savedAt).toBe(want.savedAt);
  // The contents pack to the very same bytes: nothing was added, dropped or reordered.
  expect(packBody(got).equals(packBody(want))).toBe(true);
}

describe('the .beluga-account file (BLG-1343)', () => {
  const me = generateIdentity();

  it('round-trips byte for byte without a passphrase', () => {
    const contents = contentsFor(me);
    const file = writeAccountFile(contents, { name: 'Kayra' });
    const back = readAccountFile(file);
    expectSame(back, contents);
    expect(back.identity.peerId).toBe(me.peerId);
    expect(back.summary).toMatchObject({ name: 'Kayra', peerId: me.peerId, needsPassphrase: false });
  });

  it('round-trips byte for byte with a passphrase, typed in either Unicode form', () => {
    const contents = contentsFor(me);
    const file = writeAccountFile(contents, { name: 'Kayra', passphrase: 'cafe\u0301 under the sea', scrypt: FAST });
    expectSame(readAccountFile(file, 'caf\u00e9 under the sea'), contents);
  });

  it('a file read back and saved again opens to the same contents', () => {
    const contents = contentsFor(me);
    const again = writeAccountFile(readAccountFile(writeAccountFile(contents, { name: 'Kayra' })), { name: 'Kayra' });
    expectSame(readAccountFile(again), contents);
  });

  it('round-trips an account with no device set and no settings', () => {
    const contents = { ...contentsFor(me), roster: undefined, settings: {} };
    const { roster: _r, ...bare } = contents;
    expectSame(readAccountFile(writeAccountFile(bare, { name: 'K' })), bare);
  });

  it('reads the header without the passphrase', () => {
    const file = writeAccountFile(contentsFor(me), { name: 'Kayra Ü', passphrase: 'secret words', scrypt: FAST });
    expect(readAccountHeader(file)).toMatchObject({ name: 'Kayra Ü', peerId: me.peerId, needsPassphrase: true, version: 1 });
    expect(Buffer.from(file).includes(Buffer.from('trusted'))).toBe(false);
  });

  describe('path rules: macOS, Linux and Windows', () => {
    it('joins every path with each system’s own separator', () => {
      const segments = accountPathSegments('dms/abc/2026-12.jsonl');
      expect(path.posix.join('/home/k/.beluga', ...segments)).toBe('/home/k/.beluga/dms/abc/2026-12.jsonl');
      expect(path.win32.join('C:\\Users\\k\\.beluga', ...segments)).toBe('C:\\Users\\k\\.beluga\\dms\\abc\\2026-12.jsonl');
    });

    it.each([
      ['dms/CON.json', 'device'],
      ['dms/a:b.json', 'character'],
      ['dms/abc/notes.', 'dot or a space'],
      ['dms/abc/notes ', 'dot or a space'],
      ['dms/a\\b', 'character'],
      ['../friends.json', 'not inside'],
      ['/etc/passwd', 'not inside'],
      ['C:/x', 'not inside'],
      ['projects.json', 'not part of your account'],
      ['dms', 'not part of your account'],
    ])('refuses %s', (rel, why) => {
      expect(unportableReason(rel)).toContain(why);
      expect(refusedWith(() => writeAccountFile(contentsFor(me, [{ path: rel, data: text('x') }]), { name: 'K' }))).toBe('bad-path');
    });

    it('refuses two files that would be one on a system that ignores case', () => {
      const extra = [
        { path: 'dms/abc/Log.jsonl', data: text('a') },
        { path: 'dms/abc/log.jsonl', data: text('b') },
      ];
      expect(refusedWith(() => writeAccountFile(contentsFor(me, extra), { name: 'K' }))).toBe('bad-path');
    });

    it('refuses an account with no identity', () => {
      const contents = contentsFor(me);
      expect(refusedWith(() => writeAccountFile({ ...contents, files: contents.files.slice(1) }, { name: 'K' }))).toBe('no-identity');
    });
  });

  describe('refused files, each with its own words', () => {
    const file = writeAccountFile(contentsFor(me), { name: 'Kayra', passphrase: 'right one', scrypt: FAST });

    it('a flipped byte anywhere after the prelude is "changed"', () => {
      for (const at of [24, 60, Math.floor(file.length / 2), file.length - 40, file.length - 1]) {
        const bad = Buffer.from(file);
        bad[at] = (bad[at] ?? 0) ^ 0x01;
        expect(refusedWith(() => readAccountFile(bad, 'right one')), `byte ${at}`).toBe('changed');
      }
    });

    it('a wrong passphrase, and none at all', () => {
      expect(refusedWith(() => readAccountFile(file, 'wrong one'))).toBe('wrong-passphrase');
      expect(refusedWith(() => readAccountFile(file))).toBe('needs-passphrase');
      expect(refusedWith(() => readAccountFile(file, ''))).toBe('needs-passphrase');
    });

    it('a truncated file', () => {
      for (const len of [5, 18, 40, file.length - 33, file.length - 1]) {
        expect(refusedWith(() => readAccountFile(file.subarray(0, len), 'right one')), `length ${len}`).toBe('truncated');
      }
    });

    it('not an account file at all', () => {
      expect(refusedWith(() => readAccountFile(Buffer.from('{"privateKey":"x"}')))).toBe('not-account');
      expect(refusedWith(() => readAccountHeader(Buffer.alloc(0)))).toBe('not-account');
    });

    it('a file from a newer Beluga', () => {
      const bad = Buffer.from(file);
      bad[15] = 2;
      expect(refusedWith(() => readAccountHeader(bad))).toBe('newer-version');
    });

    it('an identity that does not match the signature', () => {
      const other = generateIdentity();
      const body = packBody(contentsFor(me));
      const forged = Buffer.concat([Buffer.alloc(4), body, sign(null, Buffer.concat([Buffer.from('beluga-account-v1:'), Buffer.alloc(32)]), other.privateKey)]);
      forged.writeUInt32BE(body.length, 0);
      const bad = sealAccount({ name: 'Kayra', peerId: me.peerId, savedAt: 1 }, forged);
      expect(refusedWith(() => readAccountFile(bad))).toBe('wrong-identity');
    });

    it('contents signed by another account', () => {
      const other = generateIdentity();
      const theirs = writeAccountFile(contentsFor(other), { name: 'Not you' });
      const opened = readAccountFile(theirs);
      // Their signed contents, sealed again under your peer id: the identity inside isn't the one named.
      const body = packBody(opened);
      const signed = Buffer.concat([Buffer.alloc(4), body, sign(null, Buffer.concat([Buffer.from('beluga-account-v1:'), createHash('sha256').update(body).digest()]), other.privateKey)]);
      signed.writeUInt32BE(body.length, 0);
      expect(refusedWith(() => readAccountFile(sealAccount({ name: 'Kayra', peerId: me.peerId, savedAt: 1 }, signed)))).toBe('wrong-identity');
    });

    it('gives each problem its own plain words', () => {
      const words = (['not-account', 'newer-version', 'truncated', 'changed', 'needs-passphrase', 'wrong-passphrase', 'wrong-identity'] as const).map((p) => new AccountFileError(p).message);
      expect(new Set(words).size).toBe(words.length);
      for (const w of words) expect(w).not.toMatch(/GCM|scrypt|EBAD|undefined/);
    });
  });
});
