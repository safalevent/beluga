import { describe, expect, it } from 'vitest';
import { requestWith } from '../packages/mac/src/network/person-model.js';

/** A clicked name's card: how you know them and what's left to do (packages/mac/src/network/person-model.ts, BLG-1041). */

const id = (c: string): string => c.repeat(32);

describe('who someone is to you', () => {
  it('a request with them: theirs to you wins, an expired one is none', () => {
    const now = 1_000;
    const offer = (dir: 'in' | 'out', expiresAt = now + 1) => ({ peerId: id('b'), name: 'bob', dir, at: 1, expiresAt });
    expect(requestWith(undefined, id('b'), now)).toBeUndefined();
    expect(requestWith([offer('out')], id('b'), now)).toBe('asked');
    expect(requestWith([offer('out'), offer('in')], id('b'), now)).toBe('theyAsked');
    expect(requestWith([offer('out', now)], id('b'), now)).toBeUndefined();
  });
});
