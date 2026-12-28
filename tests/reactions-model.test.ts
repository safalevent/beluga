import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type ReactionEvent, foldReactions, reactionsOf } from '../src/shared/reactions.js';
import { DmReactions } from '../src/net/mesh/dm-reactions.js';
import { parseGroupReact } from '../src/net/mesh/groups/reactions.js';
import { LinkMessage } from '../src/net/mesh/wire.js';
import { parseArgs } from '../src/ipc/api.js';

// Emoji reactions on chat messages (BLG-702): the model every Mac folds the same way.

const ev = (by: string, emoji: string, on: boolean, at: number, id = 'msg-000001'): ReactionEvent => ({ id, emoji, by, on, at });

describe('applying changes', () => {

  it('off wins a tie, so both orders agree', () => {
    const on = ev('ann', '👍', true, 7);
    const off = ev('ann', '👍', false, 7);
    expect(reactionsOf(foldReactions([on, off]))).toEqual([]);
    expect(reactionsOf(foldReactions([off, on]))).toEqual([]);
  });

  it('merges the same changes in any order to the same chips', () => {
    const all = [ev('ann', '👍', true, 1), ev('bob', '👍', true, 2), ev('ann', '👍', false, 3), ev('cat', '😂', true, 4), ev('ann', '😂', true, 5), ev('cat', '😂', false, 6), ev('bob', '👀', true, 7)];
    const expected = reactionsOf(foldReactions(all));
    const shuffles = [[...all].reverse(), [all[3]!, all[0]!, all[6]!, all[2]!, all[5]!, all[1]!, all[4]!], [all[6]!, all[5]!, all[4]!, all[0]!, all[1]!, all[2]!, all[3]!]];
    for (const order of shuffles) expect(reactionsOf(foldReactions(order))).toEqual(expected);
    expect(expected).toEqual([
      { emoji: '👍', by: ['bob'] },
      { emoji: '😂', by: ['ann'] },
      { emoji: '👀', by: ['bob'] },
    ]);
  });
});

describe('reactions in a direct conversation, on disk', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  it('keeps both sides’ reactions next to the messages, and yours wait until they arrive', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dm-reacts-'));
    dirs.push(dir);
    const book = new DmReactions(dir);
    expect(book.mine('pal', ev('me', '👍', true, 10))).toEqual([{ emoji: '👍', by: ['me'] }]);
    expect(book.theirs('pal', ev('pal', '👍', true, 11))).toBe(true);
    expect(book.theirs('pal', ev('pal', '👍', true, 9))).toBe(false);
    expect(book.waiting('pal')).toEqual([{ to: 'pal', id: 'msg-000001', e: '👍', on: true, at: 10 }]);
    // A newer change replaces what waits for the same emoji.
    book.mine('pal', ev('me', '👍', false, 12));
    expect(book.waiting('pal')).toHaveLength(1);
    book.delivered('pal', 'msg-000001', '👍', 10);
    expect(book.waiting('pal')).toHaveLength(1);
    expect(book.nextAt('pal', 'msg-000001', '👍', 'me')).toBeGreaterThan(12);

    const again = new DmReactions(dir);
    expect(again.of('pal', 'msg-000001')).toEqual([{ emoji: '👍', by: ['pal'] }]);
    expect(again.waiting('pal')).toEqual([{ to: 'pal', id: 'msg-000001', e: '👍', on: false, at: 12 }]);
    again.delivered('pal', 'msg-000001', '👍', 12);
    expect(new DmReactions(dir).waiting('pal')).toEqual([]);
    expect(readFileSync(path.join(dir, 'dms', 'pal.reactions.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
  });
});

describe('reactions in a group log', () => {
  it('reads only well-formed reactions, and says them in words for older Macs', () => {
    expect(parseGroupReact({ text: '', react: { to: 'a'.repeat(64), e: '👍', on: true } })).toEqual({ to: 'a'.repeat(64), e: '👍', on: true });
    expect(parseGroupReact({ text: '', react: { to: 'a'.repeat(64), e: 'hi', on: true } })).toBeUndefined();
    expect(parseGroupReact({ text: '', react: { to: 'nope', e: '👍', on: true } })).toBeUndefined();
    expect(parseGroupReact({ text: 'plain' })).toBeUndefined();
  });
});

describe('the wire, the API and the shared state', () => {
  it('checks a reaction frame and the API arguments at the boundary', () => {
    expect(LinkMessage.safeParse({ t: 'dm_react', id: 'msg-000001', e: '👍', on: true, at: 1 }).success).toBe(true);
    expect(LinkMessage.safeParse({ t: 'dm_react', id: 'msg-000001', e: 'not an emoji', on: true, at: 1 }).success).toBe(false);
    expect(LinkMessage.safeParse({ t: 'dm_react', id: 'msg-000001', e: '👍'.repeat(20), on: true, at: 1 }).success).toBe(false);
    expect(LinkMessage.safeParse({ t: 'dm_react_ack', id: 'msg-000001', e: '👍', at: 1 }).success).toBe(true);
    const dm = `dm:${'a'.repeat(32)}`;
    expect(parseArgs('network.messages.react', [dm, 'msg-000001', '🎉'])).toEqual([dm, 'msg-000001', '🎉']);
    expect(parseArgs('network.messages.react', [dm, 'msg-000001', '🎉', false])).toEqual([dm, 'msg-000001', '🎉', false]);
    expect(() => parseArgs('network.messages.react', [dm, 'msg-000001', 'yes'])).toThrow();
    expect(() => parseArgs('network.messages.react', ['ws:1', 'msg-000001', '🎉'])).toThrow();
  });
});
