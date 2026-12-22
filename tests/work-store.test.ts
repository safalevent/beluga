import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initialWork, reduceWork, type Notice, type WorkState } from '../src/core/work-store.js';
import { DEFAULT_PREFS, initialState, prefsFrom, reduce, stampAction, type DomainState } from '../src/core/store.js';
import type { PeerInfo } from '../src/protocol.js';

const note = (title: string, channel?: string): Omit<Notice, 'id' | 'ts' | 'read'> => ({ kind: 'done', title, body: `${title} body`, ...(channel ? { channel } : {}) });
const add = (s: WorkState, title: string, channel?: string): WorkState => reduceWork(s, stampAction({ type: 'notice_add', notice: note(title, channel) }) as Parameters<typeof reduceWork>[1]);

describe('reduceWork: inbox', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });
  afterEach(() => vi.useRealTimers());

  it('marks a channel read, leaving other channels and channel-less notices', () => {
    let s = add(add(add(initialWork, 'a', 'ws:x'), 'b', 'room'), 'c');
    s = add(s, 'd', 'ws:x');
    s = reduceWork(s, { type: 'notice_read', channel: 'ws:x' });
    expect(s.inbox.map((n) => [n.title, n.read])).toEqual([
      ['d', true],
      ['c', false],
      ['b', false],
      ['a', true],
    ]);
  });
});

describe('reduceWork: other actions', () => {
  it('terminal exits are kept until the program starts again', () => {
    const s = reduceWork(reduceWork(initialWork, { type: 'terminal', id: 'w1', title: 'zsh' }), { type: 'terminal_exit', id: 'w1', code: 3 });
    expect(s.termExits).toEqual({ w1: 3 });
    expect(reduceWork(s, { type: 'terminal', id: 'w1', title: 'zsh' }).termExits).toEqual({});
    expect(reduceWork(s, { type: 'terminal', id: 'w1' })).toMatchObject({ terminals: {}, termExits: {} });
    expect(reduceWork(initialWork, { type: 'terminal_exit', id: 'gone', code: 0 })).toBe(initialWork);
  });
});

describe('prefs', () => {
  it('prefsFrom picks preference keys (including model, effort, shell) and ignores the rest', () => {
    const p = prefsFrom({ theme: 'light', mouse: false, model: 'sonnet', effort: 'high', shell: '/bin/zsh', name: 'kay', policy: 'auto', people: {} });
    expect(p).toEqual({ ...DEFAULT_PREFS, theme: 'light', mouse: false, model: 'sonnet', effort: 'high', shell: '/bin/zsh' });
    expect(p).not.toHaveProperty('name');
    expect(p).not.toHaveProperty('policy');
    expect(p).not.toHaveProperty('people');
  });
});

describe('trust actions', () => {
  const s0 = (): DomainState => initialState('r');

  it('trust_level sets, replaces and clears a level', () => {
    let s = reduce(s0(), { type: 'trust_level', peerId: 'b', level: 'trusted' });
    expect(s.levels).toEqual({ b: 'trusted' });
    s = reduce(s, { type: 'trust_level', peerId: 'b', level: 'blocked' });
    expect(s.levels).toEqual({ b: 'blocked' });
    s = reduce(s, { type: 'trust_level', peerId: 'c', level: 'ask' });
    s = reduce(s, { type: 'trust_level', peerId: 'b' });
    expect(s.levels).toEqual({ c: 'ask' });
  });

  it('trust: on -> trusted, keeps full; off only takes back "trusted"', () => {
    let s = reduce(s0(), { type: 'trust', peerId: 'b', trusted: true });
    expect(s.levels.b).toBe('trusted');
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('ask');
    s = reduce(s, { type: 'trust_level', peerId: 'b', level: 'full' });
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: true }).levels.b).toBe('full');
    expect(reduce(s, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('full');
    const blocked = reduce(s0(), { type: 'trust_level', peerId: 'b', level: 'blocked' });
    expect(reduce(blocked, { type: 'trust', peerId: 'b', trusted: false }).levels.b).toBe('blocked');
  });

  it('full_trust: on -> full, off -> ask', () => {
    const s = reduce(s0(), { type: 'full_trust', peerId: 'b', trusted: true });
    expect(s.levels.b).toBe('full');
    expect(reduce(s, { type: 'full_trust', peerId: 'b', trusted: false }).levels.b).toBe('ask');
    const trusted = reduce(s0(), { type: 'trust_level', peerId: 'b', level: 'trusted' });
    expect(reduce(trusted, { type: 'full_trust', peerId: 'b', trusted: false }).levels.b).toBe('trusted');
  });

  it('peers prunes levels and access of people who left', () => {
    const peer = (peerId: string): PeerInfo => ({ peerId, name: peerId, agent: true, shares: [] });
    let s = reduce(s0(), { type: 'peers', peers: [peer('a'), peer('b')] });
    s = reduce(s, { type: 'trust_level', peerId: 'a', level: 'trusted' });
    s = reduce(s, { type: 'trust_level', peerId: 'b', level: 'full' });
    s = reduce(s, { type: 'access', peerId: 'a', scope: 'full' });
    s = reduce(s, { type: 'access', peerId: 'b', scope: 'folder' });
    s = reduce(s, { type: 'peers', peers: [peer('b')] });
    expect(s.levels).toEqual({ b: 'full' });
    expect(s.access).toEqual({ b: 'folder' });
    expect(reduce(s, { type: 'peers', peers: [] }).levels).toEqual({});
  });
});
