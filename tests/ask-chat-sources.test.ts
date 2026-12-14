import { describe, expect, it } from 'vitest';
import { askChatSources } from '../src/core/assistant/ask-sources.js';
import type { DomainState } from '../src/core/store.js';

/** BLG-64: an Ask chat's Sources from its log and its steps, each with its project. */

const data = (o: unknown): string => `<chat_data>\n${JSON.stringify(o)}\n</chat_data>`;
const ME = 'me-me-me-me-me-me-me-me-me-me-me0';
const CH = 'mac:assistant:ab12';
const agent = (id: string, text: string) => ({ id, type: 'agent', channel: CH, text, status: 'done', steps: [], subagents: [], ts: 1 });

describe('askChatSources', () => {
  it('reads each turn’s answer and chat steps, and names each source’s project', () => {
    const state = {
      projects: [{ id: 'p', name: 'bob-api', workspaces: [{ id: 'w1' }] }],
      log: [{ id: 'q', type: 'chat', channel: CH, text: 'how?' }, agent('a1', `See \`chat:${ME}/ws:w1\`.`), agent('other', 'x'), { ...agent('a2', '`chat:me/mac:assistant`'), channel: 'elsewhere' }],
    } as unknown as DomainState;
    const asked: string[] = [];
    const got = askChatSources(state, CH, (id) => {
      asked.push(id);
      return id === 'a1' ? [{ tool: 'mcp__beluga_chats__read_chat', input: { ref: `${ME}/ws:w1` }, output: data({ ref: `${ME}/ws:w1`, title: 'Fix', items: [{ pos: 'm1', ts: 't', text: 'fixed it' }] }) }] : [];
    });
    expect(asked).toEqual(['a1', 'other']);
    expect(got).toEqual([{ ref: `${ME}/ws:w1`, title: 'Fix', excerpt: 'fixed it', pos: 'm1', ts: 't', cited: true, project: 'bob-api' }]);
  });
});
