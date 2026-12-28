import { describe, expect, it } from 'vitest';
import { chatMentionsIn } from '../src/shared/chat-ref.js';
import { placesTagged } from '../src/shared/place-mentions.js';
import type { PeerInfo } from '../src/protocol.js';
import { suggest, suggestAt } from '../src/ui/suggest.js';

const peers: PeerInfo[] = [
  { peerId: 'me', name: 'kay', agent: true, shares: [{ name: 'app', writable: true }] },
  { peerId: 'b', name: 'bob', agent: true, shares: [{ name: 'api', writable: false }] },
  { peerId: 'c', name: 'cat', agent: false, shares: [] },
];
const dirCache = {
  'b:api/': [
    { name: 'src', dir: true, size: 0 },
    { name: 'README.md', dir: false, size: 10 },
    { name: 'NOTES.md', dir: false, size: 5 },
  ],
  'b:api/src': [{ name: 'app.ts', dir: false, size: 1 }],
};
const ctx = { peers, selfId: 'me', dirCache };

describe('chats whose names have spaces after "@" (BLG-1845)', () => {
  const chat = (title: string, id: string) => ({ title, ref: `peer-one-two/ws:${id}`, hint: 'a chat' });
  const chats = [chat('Fix the login', 'a'), chat('Fix the logo (mobile)', 'b'), chat('Mia onboarding notes', 'c'), chat('checkout-events', 'd')];
  const withChats = { ...ctx, chats, friends: [{ name: 'Mia', online: true }], tasks: [{ key: 'BLG-24', title: 'x', status: 'todo' }] };

  it('picking one fills in the whole name, and it means that chat', () => {
    const pick = suggest('see @fix the logi', withChats)[0]!;
    expect(pick.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) ');
    expect(chatMentionsIn(pick.value).map((c) => c.ref)).toEqual([chats[0]!.ref]);
    expect(suggest(pick.value, withChats)).toEqual([]);
    const mid = suggestAt('see @fix the logi now', 'see @fix the logi'.length, (head) => suggest(head, withChats))[0]!;
    expect(mid.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) now');
  });
});

describe('places after "@" (the factories you’re in and your computers)', () => {
  const place = (id: string, kind: 'factory' | 'computer', name: string, online = true) => ({ id, kind, name, platform: 'linux' as const, online, ...(kind === 'factory' ? { factoryId: `${id}-key` } : {}) });
  const all = [place('m1', 'computer', 'Mac mini'), place('f1', 'factory', 'lucebox'), place('f2', 'factory', 'api', false)];

  it('the words mean the same places when the message is sent', () => {
    const named = (text: string) => placesTagged(text, all, ['api']).map((t) => t.place.id);
    expect(named('@lucebox run the tests, then @macmini.')).toEqual(['m1', 'f1']);
    expect(named('fix @api with @factory:api')).toEqual(['f2']);
    expect(named('fix @api, a@lucebox, @lucebox/src, `@lucebox`')).toEqual([]);
  });
});
