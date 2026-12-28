import { describe, expect, it } from 'vitest';
import { rankChats, type SearchSource } from '../src/core/search.js';
import type { LogItem } from '../src/core/store.js';

const chat = (id: string, name: string, text: string, ts: number): LogItem => ({ id, type: 'chat', channel: 'c', from: 'p', name, text, ts, byAgent: false });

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

  it('finds Chinese words inside a sentence with no spaces, and marks only them', () => {
    const sources = [chatOf('zh', ['我们修复了手机通知的问题']), chatOf('other', ['今天天气很好'])];
    for (const q of ['手机通知', '通知']) {
      const hits = rankChats(q, sources, NOW);
      expect(hits.map((h) => h.channel)).toEqual(['zh']);
      const { text, ranges } = hits[0]!.excerpts[0]!;
      expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual([q]);
    }
  });

  it('finds archived chats by content and by title, and marks them', () => {
    const sources = [chatOf('a', ['the invoice is late'], { archived: true }), chatOf('b', ['x'], { archived: true, title: 'Invoice' })];
    const results = rankChats('invoice', sources, NOW);
    expect(results.map((r) => [r.channel, r.archived])).toEqual([
      ['b', true],
      ['a', true],
    ]);
  });
});

