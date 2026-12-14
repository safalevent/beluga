import { describe, expect, it } from 'vitest';
import { continuedWords, stalledChats } from '../packages/mac/src/chat/stalled-chats.js';
import type { LogItem } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';
import { encodeFailure } from '../src/shared/run-failure.js';

const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: `Task ${id}`, ...extra }) as unknown as Workspace;
const projects = [{ id: 'p', workspaces: [ws('a'), ws('b'), ws('c'), ws('d'), ws('old', { archived: true })] } as unknown as Project];
const failed = (kind: 'network' | 'api' | 'crash' | 'usage_limit' | 'signed_out' | 'stopped'): string => encodeFailure({ kind, detail: 'x' });
let n = 0;
const card = (channel: string, status: string, text = '', owner = 'me'): LogItem => ({ id: `c${++n}`, type: 'agent', channel, owner, status, text, ts: n, requestId: `r${n}` }) as unknown as LogItem;

describe('chats that stopped together', () => {
  it('finds every chat of yours whose newest run lost its connection, failed on the API or crashed', () => {
    const log = [
      card('ws:a', 'error', failed('network')),
      card('ws:b', 'error', failed('api')),
      card('ws:c', 'error', failed('crash')),
      card('ws:d', 'done', 'all good'),
    ];
    expect(stalledChats({ log, selfId: 'me', projects }).map((c) => c.title)).toEqual(['Task a', 'Task b', 'Task c']);
  });

  it('leaves out limits, sign-ins, your own stops, running chats, friends’ runs, archived worktrees and people chats', () => {
    const log = [
      card('ws:a', 'error', failed('usage_limit')),
      card('ws:b', 'error', failed('signed_out')),
      card('ws:c', 'error', failed('stopped')),
      card('ws:d', 'error', failed('network')),
      card('ws:d', 'running'),
      card('ws:old', 'error', failed('network')),
      card('room', 'error', failed('network')),
      card('mac:x', 'error', failed('network'), 'friend'),
    ];
    expect(stalledChats({ log, selfId: 'me', projects })).toEqual([]);
  });

  it('counts chats whose turn Beluga cut off by closing or crashing', () => {
    const log = [card('ws:a', 'interrupted', 'half an answer'), card('ws:b', 'interrupted'), card('ws:c', 'interrupted', '', 'friend'), card('ws:d', 'interrupted'), card('ws:d', 'done', 'went on')];
    expect(stalledChats({ log, selfId: 'me', projects }).map((c) => c.title)).toEqual(['Task a', 'Task b']);
  });

  it('looks only at the newest run of each chat', () => {
    const log = [card('ws:a', 'error', failed('network')), card('ws:a', 'done', 'went on')];
    expect(stalledChats({ log, selfId: 'me', projects })).toEqual([]);
  });

  it('says which chats it continued', () => {
    expect(continuedWords(['A'])).toBe('Continued 1 chat: A');
    expect(continuedWords(['A', 'B', 'C', 'D', 'E', 'F'])).toBe('Continued 6 chats: A, B, C, D and 2 more');
  });
});
