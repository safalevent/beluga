import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AppState } from '../src/core/store.js';
import { initialAppState as initialState, reduceApp as reduce } from '../src/client/screen.js';
import type { PeerInfo } from '../src/protocol.js';
import { findCandidates, linkifyLine, plausiblePath, resolveLocal, resolverFor, setLinkEnv, statCached } from '../src/ui/links.js';
import { renderLog } from '../src/ui/format.js';

const values = (text: string) => findCandidates(text).map((c) => [c.kind, c.value, c.line]);

describe('finding paths and URLs in text', () => {
  it('finds files, folders, line numbers, home and absolute paths', () => {
    expect(values('see src/ui/App.tsx:42 and README.md.')).toEqual([
      ['path', 'src/ui/App.tsx', 42],
      ['path', 'README.md', undefined],
    ]);
    expect(values('in src/ui/ or ./x/y, ~/Desktop/a.png, /etc/hosts')).toEqual([
      ['path', 'src/ui/', undefined],
      ['path', './x/y', undefined],
      ['path', '~/Desktop/a.png', undefined],
      ['path', '/etc/hosts', undefined],
    ]);
    expect(values('foo.ts#L12 and a.ts:3:9')).toEqual([
      ['path', 'foo.ts', 12],
      ['path', 'a.ts', 3],
    ]);
  });

  it('ignores words, numbers, versions and mentions', () => {
    expect(values('hello world 3.5 v1.2 1/2 @claude:bob and/or')).toEqual([['path', 'and/or', undefined]]);
    expect(plausiblePath('and')).toBe(false);
    expect(plausiblePath('/')).toBe(false);
    expect(plausiblePath('Makefile.am')).toBe(true);
  });
});

describe('resolving and linkifying', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'klaud-links-'));
  mkdirSync(path.join(tmp, 'src', 'ui'), { recursive: true });
  writeFileSync(path.join(tmp, 'README.md'), '# hi');
  writeFileSync(path.join(tmp, 'src', 'ui', 'App.tsx'), 'x');

  it('only links paths that exist, against the given roots', () => {
    expect(resolveLocal('README.md', [tmp])).toEqual({ path: path.join(tmp, 'README.md'), dir: false });
    expect(resolveLocal('src/ui/', [tmp])).toEqual({ path: path.join(tmp, 'src', 'ui'), dir: true });
    expect(resolveLocal('nope.md', [tmp])).toBeUndefined();
    expect(resolveLocal(path.join(tmp, 'README.md'), [])).toEqual({ path: path.join(tmp, 'README.md'), dir: false });
    expect(statCached(path.join(tmp, 'missing'))).toBeUndefined();
  });

  const peers: PeerInfo[] = [
    { peerId: 'me', name: 'kay', shares: [], agent: true },
    { peerId: 'bob', name: 'bob', shares: [{ name: 'web', writable: false }], agent: true },
  ] as unknown as PeerInfo[];
  const state = (): AppState => reduce(reduce(initialState('room'), { type: 'peers', peers }), { type: 'welcome', self: peers[0]! });
  const chat = (from: string, text: string) => ({ id: '1', type: 'chat' as const, channel: 'room', from, name: from, text, ts: 0, byAgent: false });

  it('resolves your messages on this computer and friends’ through their shares', () => {
    setLinkEnv({ roots: () => [tmp] });
    const mine = renderLog([chat('me', 'look at `src/ui/App.tsx:3` and https://a.io')], 80, { linkify: (i) => (l) => linkifyLine(l, resolverFor(state(), i)!) });
    const links = mine.flatMap((l) => l.filter((s) => s.link).map((s) => s.link));
    expect(links).toEqual([
      { kind: 'local', path: path.join(tmp, 'src', 'ui', 'App.tsx'), dir: false, line: 3 },
      { kind: 'url', url: 'https://a.io' },
    ]);
    const bob = resolverFor(state(), chat('bob', ''))!;
    expect(bob({ kind: 'path', value: 'web/src/a.ts', start: 0, end: 0 })).toEqual({ kind: 'peer', owner: 'bob', share: 'web', path: 'src/a.ts' });
    expect(bob({ kind: 'path', value: 'other/a.ts', start: 0, end: 0 })).toBeUndefined();
    expect(bob({ kind: 'href', value: 'klaud-attachment:bob/x.png' })).toEqual({ kind: 'attachment', owner: 'bob', file: 'x.png', label: '' });
    expect(resolverFor(state(), { id: 's', type: 'system', channel: 'room', text: '', ts: 0, level: 'info' })).toBeUndefined();
  });
});
