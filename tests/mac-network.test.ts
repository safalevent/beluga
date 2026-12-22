import { describe, expect, it } from 'vitest';
import { mentionedAsk, mergeAsk } from '../packages/mac/src/network/chat-model.js';
import type { MessageView } from '../src/net/mesh/views.js';
import { conversationOf, findInvitation, mergeMessages, incomingOffers, offerSent, readCode, selfShown } from '../packages/mac/src/network/net-model.js';

/** The Mac app's friends, groups and status screens: what they say and decide (packages/mac/src/network/net-model.ts). */

const id = (c: string): string => c.repeat(32);
const msg = (from: string, ts: number, extra: Partial<MessageView> = {}): MessageView => ({ id: `${from}${ts}`, conversation: 'dm:x', from, name: from, text: 'hi', ts, mine: false, ...extra });

describe('conversations', () => {
  it('reads dm:<peer> and group:<id>, and nothing else', () => {
    expect(conversationOf(`dm:${id('a')}`)).toEqual({ kind: 'dm', peerId: id('a') });
    expect(conversationOf(`group:${'f'.repeat(32)}`)).toEqual({ kind: 'group', groupId: 'f'.repeat(32) });
    expect(conversationOf('ws:w1')).toBeUndefined();
    expect(conversationOf('group:nope')).toBeUndefined();
  });

  it('merges earlier history with the latest messages once each', () => {
    const a = msg('a', 1);
    const b = msg('a', 2);
    const c = msg('a', 3);
    expect(mergeMessages([a, b], [b, c]).map((m) => m.ts)).toEqual([1, 2, 3]);
  });
});

describe('invitations', () => {
  it('finds a link or a code in pasted text', () => {
    const secret = 'A'.repeat(22);
    expect(findInvitation(`hey, use klaud://add#${secret} tonight`)).toEqual({ text: `klaud://add#${secret}`, group: false });
    expect(findInvitation(`klaud://join#${secret}`)).toEqual({ text: `klaud://join#${secret}`, group: true });
    expect(findInvitation('klaud://add?code=K7QM-4XPA-R2TD')).toEqual({ text: 'klaud://add?code=K7QM-4XPA-R2TD', group: false });
    // New links say beluga://; klaud:// ones from before the rename still count.
    expect(findInvitation(`use beluga://add#${secret} tonight`)).toEqual({ text: `beluga://add#${secret}`, group: false });
    expect(findInvitation('beluga://join?code=K7QM-4XPA-R2TD')).toEqual({ text: 'beluga://join?code=K7QM-4XPA-R2TD', group: true });
    expect(findInvitation(' k7qm-4xpa-r2td ')).toEqual({ text: 'k7qm-4xpa-r2td', group: false });
    expect(findInvitation('hello there')).toBeUndefined();
    // A room invite (klaud://join/<invite>) isn't a network invitation.
    expect(findInvitation('klaud://join/https%3A%2F%2Fx#abc')).toBeUndefined();
  });

  it('reads codes the forgiving way', () => {
    expect(readCode('K7QM-4XPA-R2TD')).toBe('K7QM4XPAR2TD');
    expect(readCode('k7qm 4xpa r2td')).toBe('K7QM4XPAR2TD');
    expect(readCode('O1IL-0000-0000')).toBe('011100000000');
    expect(readCode('K7QM-4XPA-R2')).toBeUndefined();
    expect(readCode('UUUU-UUUU-UUUU')).toBeUndefined();
  });
});

describe('@ and / in a channel', () => {
  const people = [
    { peerId: 'p-mia', name: 'Mia' },
    { peerId: 'p-bob', name: 'Bob Stone' },
  ];

  it('turns mentions into whose Claude is asked; plain @name is the person', () => {
    expect(mentionedAsk('@claude what’s up?', 'me', people)).toEqual(['me']);
    expect(mentionedAsk('hey @claude:mia, and @claude:BobStone.', 'me', people)).toEqual(['p-mia', 'p-bob']);
    expect(mentionedAsk('@claudes ship it?', 'me', people)).toBe('all');
    expect(mentionedAsk('@Mia lunch?', 'me', people)).toBeUndefined();
    expect(mentionedAsk('see `@claude` and\n```\n@claudes\n```', 'me', people)).toBeUndefined();
    expect(mentionedAsk('mail@claude.ai', 'me', people)).toBeUndefined();
  });

  it('merges the button with the mentions', () => {
    expect(mergeAsk(['me'], ['p-mia', 'me'])).toEqual(['me', 'p-mia']);
    expect(mergeAsk(undefined, 'all')).toBe('all');
    expect(mergeAsk(['me'], undefined)).toEqual(['me']);
    expect(mergeAsk(undefined, undefined)).toBeUndefined();
  });
});

describe('one people list (BLG-202)', () => {
  const offer = (name: string, dir: 'in' | 'out', extra: { at?: number; expiresAt?: number } = {}) => ({ peerId: id(name[0]!), name, dir, at: extra.at ?? 1, expiresAt: extra.expiresAt ?? 1_000 });

  it('friend requests: yours waiting, and theirs oldest first', () => {
    const offers = [offer('mia', 'in', { at: 5 }), offer('ata', 'out', { expiresAt: 100 }), offer('bob', 'in', { at: 2 })];
    expect(incomingOffers(offers).map((o) => o.name)).toEqual(['bob', 'mia']);
    expect(incomingOffers(undefined)).toEqual([]);
    expect(offerSent(offers, id('a'), 50)).toBe(true);
    expect(offerSent(offers, id('a'), 200)).toBe(false);
    expect(offerSent(offers, id('m'), 50)).toBe(false);
  });
});

describe('selfShown', () => {
  it('never reads Online while this Mac reaches nobody (BLG-1594)', () => {
    expect(selfShown({ presence: { state: 'online' } })).toEqual({ state: 'online', line: 'Online' });
    expect(selfShown({ presence: { state: 'online' }, reach: 'reconnecting' })).toEqual({ state: 'away', line: 'Reconnecting…' });
    expect(selfShown({ presence: { state: 'dnd' }, reach: 'unreachable' })).toEqual({ state: 'offline', line: 'Not connected · retrying' });
  });
});
