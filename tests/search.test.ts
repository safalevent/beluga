import { describe, expect, it } from 'vitest';
import { rankChats, segments, type SearchSource } from '../src/core/search.js';
import type { LogItem } from '../src/core/store.js';

const chat = (id: string, name: string, text: string, ts: number): LogItem => ({ id, type: 'chat', channel: 'c', from: 'p', name, text, ts, byAgent: false });
const system = (id: string, text: string, ts: number): LogItem => ({ id, type: 'system', channel: 'c', text, ts, level: 'info' });
const agent = (id: string, ownerName: string, text: string, ts: number): LogItem => ({
  id,
  type: 'agent',
  channel: 'c',
  subagents: [],
  requestId: 'r',
  owner: 'o',
  ownerName,
  requesterName: 'kay',
  status: 'done',
  text,
  steps: [],
  ts,
});

const source = (items: LogItem[], extra: Partial<SearchSource> = {}): SearchSource => ({ channel: 'main', place: 'Chat', items, ...extra });

const DAY = 86_400_000;
const NOW = 1_000 * DAY;
const chatOf = (channel: string, texts: string[], extra: Partial<SearchSource> = {}): SearchSource => ({
  channel,
  place: channel,
  items: texts.map((text, i) => chat(`${channel}-${i}`, 'bob', text, NOW - DAY + i)),
  ...extra,
});
const channels = (query: string, sources: SearchSource[]) => rankChats(query, sources, NOW).map((r) => r.channel);
const marked = (text: string, ranges: readonly (readonly [number, number])[]) => ranges.map(([a, b]) => text.slice(a, b));

describe('rankChats', () => {
  it('returns nothing for an empty, blank or stop-word query', () => {
    const sources = [chatOf('a', ['the hello'])];
    expect(rankChats('', sources, NOW)).toEqual([]);
    expect(rankChats('  \t ', sources, NOW)).toEqual([]);
    expect(rankChats('the of', sources, NOW)).toEqual([]);
  });

  it('gives one result per chat, with the match count and every match position', () => {
    const [r] = rankChats('deploy', [chatOf('a', ['deploy now', 'no match here', 'we deploy, then deploy again'])], NOW);
    expect(r).toMatchObject({ channel: 'a', place: 'a', count: 2 });
    expect(r!.matches.map((m) => m.id)).toEqual(['a-0', 'a-2']);
    expect(marked('we deploy, then deploy again', r!.matches[1]!.ranges)).toEqual(['deploy', 'deploy']);
  });

  it('matches word forms: notify, notification and notifications', () => {
    const sources = [chatOf('a', ['we notify the user']), chatOf('b', ['a notification came']), chatOf('c', ['phone notifications are off']), chatOf('d', ['nothing to see'])];
    expect(channels('phone notifications', sources).sort()).toEqual(['a', 'b', 'c']);
    const [r] = rankChats('notifications', [sources[0]!], NOW);
    expect(marked('we notify the user', r!.matches[0]!.ranges)).toEqual(['notify']);
  });

  it('forgives a 1-letter typo in a word of 5+ letters, not in a shorter word', () => {
    const sources = [chatOf('a', ['the middleware rejects'])];
    expect(channels('midleware', sources)).toEqual(['a']);
    expect(channels('middlewxre', sources)).toEqual(['a']);
    expect(channels('rejcet', sources)).toEqual(['a']);
    expect(channels('rjecst', sources)).toEqual([]);
    expect(channels('cat', [chatOf('b', ['a car'])])).toEqual([]);
  });

  it('finds a query word inside a longer word, as the old search did, and marks only that part', () => {
    const [hit] = rankChats('auth', [chatOf('a', ['the OAuth callback fails'])], NOW);
    expect(hit?.channel).toBe('a');
    const { text, ranges } = hit!.excerpts[0]!;
    expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual(['Auth']);
  });

  it('finds Chinese words inside a sentence with no spaces, and marks only them', () => {
    const sources = [chatOf('zh', ['我们修复了手机通知的问题']), chatOf('other', ['今天天气很好'])];
    for (const q of ['手机通知', '通知']) {
      const hits = rankChats(q, sources, NOW);
      expect(hits.map((h) => h.channel)).toEqual(['zh']);
      const { text, ranges } = hits[0]!.excerpts[0]!;
      expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual([q]);
    }
  });

  it('ranks a whole-word match above a match inside a longer word', () => {
    const hits = rankChats('auth', [chatOf('inside', ['the OAuth callback fails']), chatOf('whole', ['auth fails on login'])], NOW);
    expect(hits.map((h) => h.channel)).toEqual(['whole', 'inside']);
  });

  it('does not match a Latin word of 3 letters or fewer inside a longer word ("fix" in "fixtures")', () => {
    expect(rankChats('ca', [chatOf('a', ['the OAuth callback fails'])], NOW)).toEqual([]);
    expect(rankChats('fix', [chatOf('a', ['the fixtures load offline'])], NOW)).toEqual([]);
  });

  it('finds a chat with only some of the words, below one with more of them', () => {
    const sources = [chatOf('one', ['phone phone phone phone']), chatOf('both', ['the phone got a notification'])];
    expect(channels('phone notification', sources)).toEqual(['both', 'one']);
  });

  it('ranks a chat whose title matches above one with a passing mention', () => {
    const sources = [
      chatOf('mention', ['by the way, the phone rang', 'other things', 'more talk']),
      chatOf('titled', ['how to set it up', 'other things', 'more talk'], { title: 'Phone setup' }),
    ];
    expect(channels('phone', sources)).toEqual(['titled', 'mention']);
  });

  it('finds a chat by its title alone, with the title match positions', () => {
    const [r] = rankChats('billing', [chatOf('a', ['nothing here'], { title: 'Fix billing page' })], NOW);
    expect(r).toMatchObject({ channel: 'a', count: 0, title: 'Fix billing page' });
    expect(marked('Fix billing page', r!.titleRanges)).toEqual(['billing']);
  });

  it('ranks the newer of two equal chats first', () => {
    const old = { ...chatOf('old', ['deploy failed']), items: [chat('o', 'b', 'deploy failed', NOW - 300 * DAY)] };
    const fresh = { ...chatOf('new', ['deploy failed']), items: [chat('n', 'b', 'deploy failed', NOW - DAY)] };
    expect(channels('deploy', [old, fresh])).toEqual(['new', 'old']);
  });

  it('finds archived chats by content and by title, and marks them', () => {
    const sources = [chatOf('a', ['the invoice is late'], { archived: true }), chatOf('b', ['x'], { archived: true, title: 'Invoice' })];
    const results = rankChats('invoice', sources, NOW);
    expect(results.map((r) => [r.channel, r.archived])).toEqual([
      ['b', true],
      ['a', true],
    ]);
  });

  it('gives up to 2 excerpts, the messages with the most query words first', () => {
    const [r] = rankChats('phone notification', [chatOf('a', ['phone only', 'phone and notification', 'notification only', 'phone again'])], NOW);
    expect(r!.excerpts).toHaveLength(2);
    expect(r!.excerpts[0]!.text).toBe('phone and notification');
    expect(marked(r!.excerpts[0]!.text, r!.excerpts[0]!.ranges)).toEqual(['phone', 'notification']);
  });

  it('cuts a long excerpt around its matches, with ranges that still mark the words', () => {
    const text = `${'lorem '.repeat(80)}the phone rang ${'ipsum '.repeat(80)}`;
    const [r] = rankChats('phone', [chatOf('a', [text])], NOW);
    const e = r!.excerpts[0]!;
    expect(e.text.length).toBeLessThan(text.length / 2);
    expect(e.text.startsWith('…')).toBe(true);
    expect(e.text.endsWith('…')).toBe(true);
    expect(marked(e.text, e.ranges)).toEqual(['phone']);
  });

  it('keeps the place, the newest time, the item ids and agent and system lines', () => {
    const said = { from: 'bob', name: 'bob', text: 'old deploy note', byAgent: false, ts: 3 };
    const items: LogItem[] = [agent('g', 'bob', 'deploy done', 5), { id: 's', type: 'system', channel: 'c', text: 'bob: old deploy note', ts: 9, level: 'info', said }];
    const [r] = rankChats('deploy', [source(items, { place: 'api › add-auth' })], NOW);
    expect(r).toMatchObject({ channel: 'main', place: 'api › add-auth', ts: 5, count: 2 });
    expect(r!.matches.map((m) => [m.id, m.ts])).toEqual([
      ['g', 5],
      ['s', 3],
    ]);
    expect(r!.excerpts[0]!.who).toBe("bob's Claude");
  });
});

describe('segments', () => {
  it('splits a text into plain and marked parts', () => {
    expect(segments('the phone rang', [[4, 9]])).toEqual([
      { text: 'the ', match: false },
      { text: 'phone', match: true },
      { text: ' rang', match: false },
    ]);
    expect(segments('ab', [])).toEqual([{ text: 'ab', match: false }]);
  });
});
