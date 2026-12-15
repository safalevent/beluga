import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bookKey, highest, linkHash, localHash, mineOf, relation, teamStatus } from '../src/core/team/env-book.js';
import { writeTeamKeys } from '../src/core/team/env-files.js';
import { newerVersion, teamEnvCounts } from '../src/shared/team-env.js';

/** BLG-1071: versions every Mac agrees on, fingerprints only a link's two Macs can match, and each key's state. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ATA = 'a'.repeat(32);
const KAY = 'k'.repeat(32);
const files = (vars: Record<string, string>) => new Map([['.env', new Map(Object.entries(vars))]]);

describe('versions', () => {
  it('the higher counter wins, then the higher author: the same answer on every Mac', () => {
    expect(newerVersion({ l: 2, a: '' }, { l: 1, a: KAY })).toBe(true);
    expect(newerVersion({ l: 1, a: KAY }, { l: 1, a: ATA })).toBe(true);
    expect(newerVersion({ l: 1, a: ATA }, { l: 1, a: KAY })).toBe(false);
    expect(newerVersion({ l: 1, a: ATA }, { l: 1, a: ATA })).toBe(false);
  });

  it('a fingerprint matches on its own link only, and a change here since is told apart', () => {
    expect(linkHash('tl_one', 'v')).toBe(linkHash('tl_one', 'v'));
    expect(linkHash('tl_one', 'v')).not.toBe(linkHash('tl_two', 'v'));
    expect(linkHash('tl_one', 'sk_live_secret')).toMatch(/^[\w-]{22}$/);
    const book = { [bookKey('.env', 'K')]: { l: 3, a: ATA, at: 5, h: localHash('v') } };
    expect(mineOf(book, '.env', 'K', 'v')).toEqual({ v: { l: 3, a: ATA, at: 5 }, changed: false });
    expect(mineOf(book, '.env', 'K', 'w').changed).toBe(true);
    expect(mineOf({}, '.env', 'K', 'w')).toEqual({ v: { l: 0, a: '', at: 0 }, changed: false });
  });

  it('how their value compares: the same, newer, older, or different', () => {
    const mine = { v: { l: 2, a: ATA, at: 1 }, changed: false };
    const w = (l: number, h = 'x', c?: true) => ({ k: 'K', h, l, a: ATA, at: 1, ...(c ? { c } : {}) });
    expect(relation(mine, 'same', w(1, 'same'))).toBe('same');
    expect(relation(mine, 'h', w(3))).toBe('newer');
    expect(relation(mine, 'h', w(1))).toBe('older');
    expect(relation(mine, 'h', w(2))).toBe('differs');
    // Their changed value isn't a newer version, whatever its counter says.
    expect(relation(mine, 'h', w(3, 'x', true))).toBe('differs');
    expect(relation({ ...mine, changed: true }, 'h', w(1))).toBe('differs');
  });
});

describe('each key with the team', () => {
  it('same, newer, differs, only yours, only theirs; the highest counter anywhere', () => {
    const here = files({ SAME: '1', NEWER: 'old', DIFF: 'mine', ONLY: 'x' });
    const link = 'tl_ab';
    const theirs = [{ path: '.env', keys: [
      { k: 'SAME', h: linkHash(link, '1'), l: 0, a: '', at: 0 },
      { k: 'NEWER', h: linkHash(link, 'new'), l: 4, a: ATA, at: 9 },
      { k: 'DIFF', h: linkHash(link, 'theirs'), l: 0, a: '', at: 0 },
      { k: 'THEIRS', h: linkHash(link, 't'), l: 0, a: '', at: 0 },
    ] }];
    const status = teamStatus(here, {}, [{ peerId: ATA, name: 'ata', linkId: link, seen: 1, files: theirs }]);
    const of = (k: string) => status.find((s) => s.key === k)!;
    expect(Object.fromEntries(status.map((s) => [s.key, s.state]))).toEqual({ DIFF: 'differs', NEWER: 'newer', ONLY: 'only-you', SAME: 'same', THEIRS: 'theirs' });
    expect(of('NEWER').from).toEqual({ peerId: ATA, name: 'ata', at: 9 });
    expect(of('ONLY').peers[0]!.rel).toBe('missing');
    expect(teamEnvCounts(status)).toEqual({ same: 1, newer: 1, differs: 1, 'only-you': 1, theirs: 1 });
    expect(highest({}, [{ peerId: ATA, name: 'ata', linkId: link, seen: 1, files: theirs }], '.env', 'NEWER')).toBe(4);
  });
});

describe('writing a value you chose', () => {
  it('replaces that key’s line in place (export kept), adds what’s missing, leaves the rest', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'beluga-teambook-'));
    dirs.push(root);
    writeFileSync(path.join(root, '.env'), '# keep me\nexport A=old\nB=keep\n');
    const keys = await writeTeamKeys(root, '.env', { A: 'new', B: 'theirs', C: '3' }, 'ata', new Date('2026-11-30T00:00:00Z'), new Set(['A']));
    expect(keys).toEqual(['A', 'C']);
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('# keep me\nexport A=new\nB=keep\n\n# From ata through Beluga, 2026-11-30\nC=3\n');
  });
});
