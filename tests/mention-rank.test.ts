import { describe, expect, it } from 'vitest';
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
  it('a finished name is first, so Return never picks a neighbour', () => {
    expect(labels('miachen').slice(0, 2)).toEqual(['@MiaChen', '@claude:MiaChen']);
    expect(labels('claude')[0]).toBe('@claude');
  });

  it('a picked chat with marks in its title is read back as that chat', () => {
    const picked = suggest("see @what's-new", ctx)[0]!;
    expect(chatMentionsIn(picked.value).map((c) => c.ref)).toEqual(['mypeerid/ws:c4']);
  });

  it('a mark after a name ends it, so Return sends', () => {
    for (const typed of ["miachen'", 'miachen?', 'miachen,', 'miachen)', "miachen's", 'miachen’s', 'landing!', "landing's"]) expect(labels(typed)).toEqual([]);
  });
});

describe('rank', () => {
  const found = (typed: string, title: string) => rank(typed, [title], (t) => [t]).length;

  it('a long paste after "@" is searched as it is (with typos, 2,000 characters crashed the process)', () => {
    for (const paste of ['abcdefghij'.repeat(200), 'abc-'.repeat(500), 'абвг'.repeat(500)]) {
      expect(found(paste, 'Fix the login')).toBe(0);
      expect(found(paste, paste)).toBe(1);
    }
    expect(typedMention(`@${'a'.repeat(5000)}?`)).toBeUndefined();
  });
});
