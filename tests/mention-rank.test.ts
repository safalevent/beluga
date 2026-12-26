import { describe, expect, it } from 'vitest';
import { channelSuggestions } from '../packages/mac/src/network/chat-model.js';
import { chatMentionsIn } from '../src/shared/chat-ref.js';
import type { TaskMention } from '../src/shared/task-refs.js';
import { rank } from '../src/ui/mention-rank.js';
import { type SuggestContext, suggest, typedMention } from '../src/ui/suggest.js';

/** What typing "@…" in a chat puts first (BLG-1843): uFuzzy's matches, the section with the best one on top. */

const task = (key: string, title: string, status = 'todo', elsewhere?: string): TaskMention => ({ key, title, status, open: status !== 'done', ...(elsewhere ? { elsewhere } : {}) });
const chat = (title: string, id: string) => ({ title, ref: `mypeerid/ws:${id}`, hint: 'Worktree' });
const file = (name: string, dir = false) => ({ name, dir, size: 1 });
const ctx: SuggestContext = {
  peers: [],
  selfId: 'me',
  friends: [{ name: 'Mia Chen', online: true }, { name: 'Çağrı', online: true }, { name: "Pat O'Brien", online: true }],
  projects: [{ name: 'landing' }, { name: 'bob-api' }],
  tasks: [
    task('BLG-3', 'Improve tagging helper suggestions'),
    task('BLG-7', 'Fix the login redirect', 'done'),
    task('BLG-12', 'Login with a passkey', 'backlog'),
    task('BLG-15', 'Dark mode for the board'),
    task('BLG-18', 'Retry failed payments'),
    task('BLG-19', "Don't lose the draft (Q&A, C# and 50% off)"),
    task('BLG-20', 'Bildirimleri İstanbul saatine göre gönder'),
    task('OPS-4', 'Rotate the deploy keys', 'todo', 'ops'),
  ],
  chats: [chat('checkout-events', 'c1'), chat('Why the login page is slow', 'c2'), chat('What’s new in sync', 'c4'), chat('Почему падает сборка', 'c3')],
  entries: (dir) => (dir ? undefined : [file('docs', true), file('BoxSuggestions.tsx'), file('login.ts'), file('payments.ts'), file('package.json'), file('.env')]),
  keys: ['OPENAI_API_KEY'],
};
const labels = (typed: string): string[] => suggest(`look at @${typed}`, ctx).map((s) => s.label);

describe('the "@" list puts the intended item first', () => {
  it.each([
    ['a word of a title', 'tagging', '@BLG-3'],
    ['two words of a title, apart', 'improve-suggestions', '@BLG-3'],
    ['words in another order', 'mode-dark', '@BLG-15'],
    ['letters swapped', 'taggign', '@BLG-3'],
    ['a letter missing', 'sugestions', '@BLG-3'],
    ['a wrong letter', 'passkay', '@BLG-12'],
    ['a task key', 'blg-12', '@BLG-12'],
    ['a key without its dash', 'blg12', '@BLG-12'],
    ['a chat by part of its name', 'events', '@checkout-events'],
    ['a surname', 'chen', '@MiaChen'],
    ['a name without its accents', 'cagri', '@Çağrı'],
    ['a capital İ typed plain', 'istanbul', '@BLG-20'],
    ['another script', 'сборка', '@Почему падает сборка'],
    ['the second word of a project', 'api', '$OPENAI_API_KEY'],
    ['a file by its name', 'login.ts', '@login.ts'],
    ['a word inside a file’s name', 'boxsug', '@BoxSuggestions.tsx'],
    ['a folder', 'docs', '@docs/'],
    ['an apostrophe', "don't", '@BLG-19'],
    ['a curly one', 'don’t', '@BLG-19'],
    ['none typed', 'dont', '@BLG-19'],
    ['a straight one for a curly one', "what's", '@What’s new in sync'],
    ['a name with one', "o'brien", '@PatOBrien'],
    ['an ampersand', 'q&a', '@BLG-19'],
  ])('%s: @%s', (_what, typed, first) => {
    expect(labels(typed)[0]).toBe(first);
  });

  it('a better match brings its section up; a section stays whole', () => {
    // The file starts with it, the title only has it as a word.
    expect(labels('payments')).toEqual(['@payments.ts', '@BLG-18']);
    // As good a match: tasks before files, open ones before done ones. The chat only has it as a word.
    expect(labels('login')).toEqual(['@BLG-12', '@BLG-7', '@login.ts', '@Why the login page is slow']);
  });

  it('a finished name is first, so Return never picks a neighbour', () => {
    expect(labels('miachen').slice(0, 2)).toEqual(['@MiaChen', '@claude:MiaChen']);
    expect(labels('claude')[0]).toBe('@claude');
  });

  it('"claude:" is a name being spelled out: only what starts with it', () => {
    expect(labels('claude:')).toEqual(['@claude:MiaChen', '@claude:Çağrı', '@claude:PatOBrien']);
  });

  it('a picked chat with marks in its title is read back as that chat', () => {
    const picked = suggest("see @what's-new", ctx)[0]!;
    expect(chatMentionsIn(picked.value).map((c) => c.ref)).toEqual(['mypeerid/ws:c4']);
  });

  it('an apostrophe and spaces together', () => {
    for (const typed of ["what's new in", 'what’s new', 'whats new']) expect(labels(typed)).toEqual(['@What’s new in sync']);
  });

  it('a mark after a name ends it, so Return sends', () => {
    for (const typed of ["miachen'", 'miachen?', 'miachen,', 'miachen)', "miachen's", 'miachen’s', 'landing!', "landing's"]) expect(labels(typed)).toEqual([]);
  });

  it('nothing for words nothing has, hidden files, or two letters inside a word', () => {
    for (const typed of ['zebra', 'kubernetes', 'env', 'gg']) expect(labels(typed)).toEqual([]);
  });

  it('other projects’ tasks stay last, and never on a typo or a few letters', () => {
    expect(labels('deploy')).toEqual(['@OPS-4']);
    expect(labels('ops-4')).toEqual(['@OPS-4']);
    expect(labels('dep')).toEqual([]);
    expect(labels('delpoy')).toEqual([]);
  });
});

describe('rank', () => {
  const found = (typed: string, title: string) => rank(typed, [title], (t) => [t]).length;

  it('a typo is forgiven up to 25 characters, a longer name only as it is', () => {
    expect(found('notificatoin-settings-pag', 'Notification settings page')).toBe(1);
    expect(found('notificatoin-settings-page', 'Notification settings page')).toBe(0);
    expect(found('notification-settings-page-for-every-project', 'Notification settings page for every project')).toBe(1);
  });

  it('a long paste after "@" is searched as it is (with typos, 2,000 characters crashed the process)', () => {
    for (const paste of ['abcdefghij'.repeat(200), 'abc-'.repeat(500), 'абвг'.repeat(500)]) {
      expect(found(paste, 'Fix the login')).toBe(0);
      expect(found(paste, paste)).toBe(1);
    }
    expect(typedMention(`@${'a'.repeat(5000)}?`)).toBeUndefined();
  });

  it('more words than it puts in order still find it', () => {
    expect(rank('board-the-for-mode-dark', ['Dark mode for the board', 'Dark mode'], (t) => [t]).map((m) => m.item)).toEqual(['Dark mode for the board']);
  });
});

it('a friends’ channel ranks the same way', () => {
  const of = (typed: string) => channelSuggestions(`@${typed}`, { people: [{ peerId: 'm', name: 'Mia Chen' }], tasks: ctx.tasks!, projects: [{ id: 'p', name: 'landing' }], chats: ctx.chats }).map((s) => s.value);
  expect(of('chen')).toEqual(['@MiaChen ', '@claude:MiaChen ']);
  expect(of('lading')[0]).toBe('@landing ');
  expect(of('taggign')[0]).toBe('@BLG-3 ');
  expect(of('claude')[0]).toBe('@claude ');
});
