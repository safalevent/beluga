import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_CHATS_KEPT, MacAssistant } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { SentinelChats } from '../src/core/sentinel/chat.js';
import { Store, initialState } from '../src/core/store.js';
import { CHAT_LIMIT_NONE, chatFits } from '../src/shared/chat-limit.js';
import { waitFor } from './helpers.js';

/** BLG-563: how many chats Your Mac and Sentinel keep is a setting, up to no limit, and the refusal says where. */

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-chat-limit-'));

function store(chatLimit?: number): Store {
  const s = new Store(initialState('room', 'auto'));
  s.dispatch({ type: 'identity', selfId: 'me', isHost: true, home: '/Users/k' });
  if (chatLimit !== undefined) s.dispatch({ type: 'prefs', prefs: { chatLimit } });
  return s;
}

const mac = (s: Store): MacAssistant => new MacAssistant({ store: s, dir: tmp(), selfId: () => 'me', system: pretendSystem(), claudeDir: tmp() });
const sentinel = (s: Store): SentinelChats => new SentinelChats({ store: s, dir: null, selfId: () => 'me', claudeDir: tmp() });

describe('the setting', () => {
  it('fits: under the limit, never past it, always with no limit', () => {
    expect(chatFits(29, 30)).toBe(true);
    expect(chatFits(30, 30)).toBe(false);
    expect(chatFits(5000, CHAT_LIMIT_NONE)).toBe(true);
    expect(chatFits(30, undefined)).toBe(false);
  });
});

describe.each([
  ['Your Mac', mac, 'Your Mac chats'],
  ['Sentinel', sentinel, 'Sentinel chats'],
] as const)('%s chats', (_name, make, what) => {
  it('stops at the limit, pointing to Settings', () => {
    const s = store(3);
    const chats = make(s);
    chats.newChat();
    chats.newChat();
    expect(() => chats.newChat()).toThrow(`3 ${what} are open, your limit. Delete one you’re done with, or raise the limit in Settings › Agent › Open chats.`);
  });
});

/**
 * BLG-568: an hourly sentinel working in Your Mac opened a chat each run; at the 30th every run
 * failed on the limit. Beluga's own chats don't count, don't take your tab, and only the newest few stay.
 */
describe('chats a sentinel opens in Your Mac', () => {
  it('are never refused by the limit, and your own + isn’t blocked by them', () => {
    const s = store(2);
    const m = mac(s);
    for (let i = 0; i < 5; i++) m.newChat({ auto: true });
    // Yours: the first chat and one more fit; the third doesn't.
    m.newChat();
    expect(() => m.newChat()).toThrow('2 Your Mac chats are open, your limit');
  });

  it('only the newest are kept; yours, the open one and one working now always stay', async () => {
    const s = store(CHAT_LIMIT_NONE);
    const m = mac(s);
    const yours = m.newChat();
    const first = m.newChat({ auto: true });
    const second = m.newChat({ auto: true });
    m.openChat(first);
    s.dispatch({ type: 'agent_event', owner: 'me', requestId: 'r1', requester: 'me', event: 'started', text: '', ts: 1, channel: `mac:assistant:${second}`, itemId: 'i1' });
    const made = [first, second];
    for (let i = 0; i < AUTO_CHATS_KEPT + 3; i++) made.push(m.newChat({ auto: true }));
    await waitFor(() => m.chats().chats.length === 2 + AUTO_CHATS_KEPT);
    const ids = m.chats().chats.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['main', yours, first, second, ...made.slice(-(AUTO_CHATS_KEPT - 2))]));
    expect(ids).not.toContain(made[2]);
  });
});
