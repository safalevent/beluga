import { describe, expect, it } from 'vitest';
import { asBelugaLink, kindOfCode } from '../src/shared/codes.js';

const ID = 'a'.repeat(64);

describe('kindOfCode', () => {
  it('reads links of both channels', () => {
    expect(kindOfCode(`beluga://factory#${ID}.token1234567890ab`)).toEqual({ kind: 'factory', channel: 'stable' });
    expect(kindOfCode(` beluga-pre://factory#${ID}.token1234567890ab?r=wss%3A%2F%2Fx `)).toEqual({ kind: 'factory', channel: 'pre' });
    expect(kindOfCode('beluga://computer#abcdefghijklmnopqrstuv').kind).toBe('computer');
    expect(kindOfCode('beluga://device#abcdefghijklmnopqrstuv').kind).toBe('phone');
    expect(kindOfCode('beluga://add?code=K7QM-4XPA-R2TD').kind).toBe('friend');
    expect(kindOfCode('klaud://join#abc').kind).toBe('friend');
    expect(kindOfCode('beluga-pre://task/BLG-12')).toEqual({ kind: 'task', channel: 'pre' });
    expect(kindOfCode('beluga://chat/owner/ch').kind).toBe('chat');
    expect(kindOfCode('beluga://somewhere').kind).toBe('unknown');
  });

  it('tells bare codes apart where their letters do', () => {
    // A U: only a factory makes it.
    expect(kindOfCode('BUIL-DBOX-2468')).toEqual({ kind: 'factory' });
    // A 0 or 1: never a factory's.
    expect(kindOfCode('K7QM-4XPA-R2T0')).toEqual({ kind: 'computer' });
    expect(kindOfCode('k7qm 4xpa r2t1')).toEqual({ kind: 'computer' });
    // Letters both use: it could be either.
    expect(kindOfCode('K7QM-4XPA-R2TD')).toEqual({ kind: 'either' });
    expect(kindOfCode('too short').kind).toBe('unknown');
    expect(kindOfCode('').kind).toBe('unknown');
  });

  it('reads a Beluga Pre link as the beluga:// link every parser knows', () => {
    expect(asBelugaLink(`beluga-pre://factory#${ID}.t`)).toBe(`beluga://factory#${ID}.t`);
    expect(asBelugaLink('beluga://add#x')).toBe('beluga://add#x');
  });
});
