import { describe, expect, it } from 'vitest';
import { ago, eventWords, linkTarget, localCrumbs, remoteCrumbs, shareAt, syncWords, tilde, whoSees } from '../packages/mac/src/views/files-page/files-page-model.js';
import type { SyncLinkView } from '../src/core/sync/sync-store.js';

const HOME = '/Users/kayra';
const link = (patch: Partial<SyncLinkView>): SyncLinkView => ({ owner: 'o', ownerName: 'Kayra', share: 'kb', label: 'Key and Board', localRoot: `${HOME}/Desktop/Key and Board`, phase: 'synced', ...patch });

describe('the Files page’s words (BLG-1313)', () => {
  it('walks up from your home by its name, and from the disk’s top elsewhere', () => {
    expect(localCrumbs(HOME, `${HOME}/Desktop/Key and Board`, 'kayra')).toEqual([
      { label: 'kayra', path: HOME },
      { label: 'Desktop', path: `${HOME}/Desktop` },
      { label: 'Key and Board', path: `${HOME}/Desktop/Key and Board` },
    ]);
    expect(localCrumbs(HOME, '/Applications', 'kayra')).toEqual([
      { label: 'Macintosh HD', path: '/' },
      { label: 'Applications', path: '/Applications' },
    ]);
    expect(remoteCrumbs('Kayra · Key and Board', 'art/logos')).toEqual([
      { label: 'Kayra · Key and Board', path: '' },
      { label: 'art', path: 'art' },
      { label: 'logos', path: 'art/logos' },
    ]);
  });

  it('says how a linked folder is doing', () => {
    const now = 1_000_000_000;
    expect(syncWords(link({ phase: 'synced', files: 12, lastSynced: now - 120_000 }), now)).toMatchObject({ title: 'Up to date', detail: '12 files · checked 2 min ago', tone: 'ok' });
    expect(syncWords(link({ phase: 'syncing', pending: 1 }), now)).toMatchObject({ title: 'Syncing 1 file…', busy: true });
    expect(syncWords(link({ phase: 'offline' }), now)).toMatchObject({ title: 'Waiting for Kayra', tone: 'warn' });
    expect(syncWords(link({ phase: 'error', detail: 'One file couldn’t sync.' }), now)).toMatchObject({ title: 'Couldn’t sync', detail: 'One file couldn’t sync.', tone: 'error' });
  });

  it('puts a friend’s folder in the folder picked, unless that is the one', () => {
    expect(linkTarget('/Users/b/Desktop', 'Key and Board')).toBe('/Users/b/Desktop/Key and Board');
    expect(linkTarget('/Users/b/Desktop/Key and Board/', 'Key and Board')).toBe('/Users/b/Desktop/Key and Board');
    expect(linkTarget('/Users/b', 'a/b:c')).toBe('/Users/b/a-b-c');
  });

  it('finds the shared folder a folder is in, and who sees it', () => {
    const mine = [
      { name: 'Desktop', root: `${HOME}/Desktop` },
      { name: 'kb', root: `${HOME}/Desktop/Key and Board`, private: true, allowed: ['b', 'm'], sync: true },
    ];
    expect(shareAt(mine, `${HOME}/Desktop/Key and Board/art`)?.name).toBe('kb');
    expect(shareAt(mine, `${HOME}/Desktop/Other`)?.name).toBe('Desktop');
    expect(shareAt(mine, `${HOME}/Documents`)).toBeUndefined();
    expect(shareAt(mine, `${HOME}/Desktop/Key and Board 2`)?.name).toBe('Desktop');
    const names: Record<string, string> = { b: 'Bran', m: 'Mia' };
    expect(whoSees(mine[1]!, (id) => names[id]!)).toBe('Bran and Mia');
    expect(whoSees(mine[0]!, () => '')).toBe('everyone in the room');
  });

  it('says what moved, and when', () => {
    expect(eventWords({ id: '1', owner: 'o', share: 's', ts: 0, who: 'Bran', what: 'added', path: 'art/logo.svg', dir: 'in' })).toBe('Bran added logo.svg');
    expect(eventWords({ id: '1', owner: 'o', share: 's', ts: 0, who: 'You', what: 'conflict', path: 'doc.md', dir: 'in' })).toBe('You kept both copies of doc.md');
    expect(ago(1000, 20_000)).toBe('just now');
    expect(ago(0, 3 * 3_600_000)).toBe('3 h ago');
    expect(tilde(HOME, `${HOME}/Desktop`)).toBe('~/Desktop');
    expect(tilde(HOME, '/tmp')).toBe('/tmp');
  });
});
