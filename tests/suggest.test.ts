import { describe, expect, it } from 'vitest';
import { chatMentionsIn } from '../src/shared/chat-ref.js';
import { placesTagged } from '../src/shared/place-mentions.js';
import type { PeerInfo } from '../src/protocol.js';
import { caretAfter, openTarget, peopleSuggestions, suggest, suggestAt } from '../src/ui/suggest.js';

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
const values = (buffer: string) => suggest(buffer, ctx).map((s) => s.value);

describe('suggest', () => {
  it('finds a file by its name in any folder, the closest name first, under people and what is right here', () => {
    const files = ['suggestions.md', 'dist.ts', 'src/ui/suggest.ts', 'src/ui/suggest-more.ts', 'src/bobby.ts', 'src/a/index.ts', 'src/b/index.ts'];
    const at = (buffer: string, truncated = false) => suggest(buffer, { ...ctx, entries: () => [{ name: 'dist', dir: true, size: 0 }], files: { files, truncated } }).map((s) => s.value);
    expect(at('see @suggest')).toEqual(['see @suggestions.md ', 'see @src/ui/suggest.ts ', 'see @src/ui/suggest-more.ts ']);
    expect(at('@index')).toEqual(['@src/a/index.ts ', '@src/b/index.ts ']);
    expect(at('@bob')).toEqual(['@claude:bob ', '@src/bobby.ts ']);
    expect(at('@src/')).toEqual(['@src/ui/', '@src/a/', '@src/b/', '@src/bobby.ts ']);
    // A typo, when no name has the words.
    expect(at('@sugest')).toContain('@src/ui/suggest.ts ');
    // Very many names that match: the very name is still first.
    const many = [...Array.from({ length: 5000 }, (_, i) => `a/player${i}.cs`), 'z/player.cs'];
    expect(suggest('@player', { ...ctx, entries: () => [], files: { files: many, truncated: false } })[0]?.value).toBe('@z/player.cs ');
    // The folder's own listing has what git ignores: used only while the list isn't whole.
    expect(at('@dist')).toEqual(['@dist.ts ']);
    expect(at('@dist', true)).toEqual(['@dist/']);
  });

  it('autocompletes files and folders inside a share for /open', () => {
    expect(values('/open bob:api/')).toEqual(['/open bob:api/src/', '/open bob:api/README.md', '/open bob:api/NOTES.md']);
    expect(values('/open bob:api/re')).toEqual(['/open bob:api/README.md']);
    expect(values('/open bob:api/src/')).toEqual(['/open bob:api/src/app.ts']);
    expect(values('/open bob:api/nothing-cached/')).toEqual([]);
    const [dir, file] = suggest('/open bob:api/', ctx);
    expect(dir).toMatchObject({ label: 'src/', enter: 'complete' });
    expect(file).toMatchObject({ label: 'README.md', enter: 'submit' });
  });

  it('knows which folder to fetch for /open', () => {
    expect(openTarget('/open bob:api/', peers)).toEqual({ owner: 'b', share: 'api', path: '' });
    expect(openTarget('/open bob:api/src/ap', peers)).toEqual({ owner: 'b', share: 'api', path: 'src' });
    expect(openTarget('/open bob:nope/', peers)).toBeUndefined();
    expect(openTarget('/open zed:api/', peers)).toBeUndefined();
    expect(openTarget('/open bob', peers)).toBeUndefined();
  });

  it('suggests Claude mentions for @', () => {
    expect(values('@')).toEqual(['@claude ', '@claude:bob ', '@claudes ']);
    expect(values('hey @claude:')).toEqual(['hey @claude:bob ']);
    // The very name first, so Return on a finished "@claude" never picks bob's (BLG-1843).
    expect(values('@claude')).toEqual(['@claude ', '@claude:bob ', '@claudes ']);
    expect(values('email@x')).toEqual([]);
    expect(values('plain text')).toEqual([]);
  });
});

describe('peopleSuggestions (New Task, BLG-342)', () => {
  const people = [
    { name: 'Ata Demir', hint: 'on bob-api' },
    { name: 'Mia Chen', hint: 'a friend' },
  ];
  it('"@" offers only people, the team first; a typed name or surname narrows it', () => {
    expect(peopleSuggestions('ask @', people).map((s) => [s.label, s.hint, s.value])).toEqual([
      ['@AtaDemir', 'on bob-api', 'ask @AtaDemir '],
      ['@MiaChen', 'a friend', 'ask @MiaChen '],
    ]);
    expect(peopleSuggestions('ask @mi', people).map((s) => s.label)).toEqual(['@MiaChen']);
    expect(peopleSuggestions('ask @chen', people).map((s) => s.label)).toEqual(['@MiaChen']);
  });
  it('nothing for commands, paths, Claudes, a finished name or no "@"', () => {
    expect(peopleSuggestions('/help', people)).toEqual([]);
    expect(peopleSuggestions('@src/', people)).toEqual([]);
    expect(peopleSuggestions('@claude:a', people)).toEqual([]);
    expect(peopleSuggestions('@MiaChen', people)).toEqual([]);
    expect(peopleSuggestions('mia', people)).toEqual([]);
  });
});

describe('an @ typed in the middle of the words', () => {
  const at = (buffer: string, caret: number | undefined | false) => suggestAt(buffer, caret, (head) => suggest(head, ctx));

  it('picking one fills it in there and keeps the words after it, the caret after its space', () => {
    const text = 'ask @cl about this';
    const pick = at(text, 'ask @cl'.length)[0]!;
    expect(pick.value).toBe('ask @claude about this');
    expect(caretAfter(pick, pick.value)).toBe('ask @claude '.length);
    // Written shorter by the box (a chat's chip): the caret keeps its place before the words after it.
    expect(caretAfter(pick, 'ask @c about this')).toBe('ask @c '.length);
  });

  it('nothing when the caret is inside a word, not on an @, moved there, or in a command', () => {
    expect(at('ask @claude now', 'ask @cl'.length)).toEqual([]);
    expect(at('ask claude now', 'ask cl'.length)).toEqual([]);
    expect(at('ask @cl now', false)).toEqual([]);
    expect(at('/follow b now', '/follow b'.length)).toEqual([]);
  });
});

describe('chats whose names have spaces after "@" (BLG-1845)', () => {
  const chat = (title: string, id: string) => ({ title, ref: `peer-one-two/ws:${id}`, hint: 'a chat' });
  const chats = [chat('Fix the login', 'a'), chat('Fix the logo (mobile)', 'b'), chat('Mia onboarding notes', 'c'), chat('checkout-events', 'd')];
  const withChats = { ...ctx, chats, friends: [{ name: 'Mia', online: true }], tasks: [{ key: 'BLG-24', title: 'x', status: 'todo' }] };
  const labels = (buffer: string) => suggest(buffer, withChats).filter((s) => s.kind === 'chat').map((s) => s.label);

  it('keeps matching as the name is typed, spaces and all', () => {
    for (const typed of ['@fix', '@Fix ', '@fix the', '@fix the lo']) expect(labels(`see ${typed}`)).toEqual(['@Fix the login', '@Fix the logo (mobile)']);
    expect(labels('@fix the logi')).toEqual(['@Fix the login']);
    expect(labels('@the logo (mob')).toEqual(['@Fix the logo (mobile)']);
    expect(labels('@checkout')).toEqual(['@checkout-events']);
  });

  it('picking one fills in the whole name, and it means that chat', () => {
    const pick = suggest('see @fix the logi', withChats)[0]!;
    expect(pick.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) ');
    expect(chatMentionsIn(pick.value).map((c) => c.ref)).toEqual([chats[0]!.ref]);
    expect(suggest(pick.value, withChats)).toEqual([]);
    const mid = suggestAt('see @fix the logi now', 'see @fix the logi'.length, (head) => suggest(head, withChats))[0]!;
    expect(mid.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) now');
  });

  it('offers nothing for the words of a message, or right after a whole name', () => {
    for (const text of ['@fix the lo now', '@fi the', '@ix the', '@mia can you', '@mia ', '@BLG-24 ', '@claude fix the login', 'mail a@fix the']) expect(labels(text)).toEqual([]);
    expect(labels('@mia onb')).toEqual(['@Mia onboarding notes']);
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
