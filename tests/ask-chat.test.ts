import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ASK_CHATS_KEPT, MacAssistant } from '../src/core/assistant/assistant.js';
import { attachAssistant } from '../src/core/assistant/registry.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { Store, initialState } from '../src/core/store.js';
import { ASSISTANT_HANDLERS } from '../src/ipc/assistant-handlers.js';
import { assistantChannel } from '../src/shared/assistant.js';

/**
 * BLG-63: one API call (assistant.ask) starts an Ask chat: a new Your Mac chat marked `ask`, open now,
 * with the question as its first message. Its runs are read-only (forRun says `ask`), it isn't counted
 * in Open chats, and only the newest ASK_CHATS_KEPT of them stay.
 */

const ME = 'me';

function make() {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-ask-'));
  const a = new MacAssistant({ store, dir, selfId: () => ME, system: pretendSystem(), tidy: false });
  const askOwnClaude = vi.fn((_prompt: string, _channel: string): string | undefined => 'req-1');
  const session = { askOwnClaude };
  attachAssistant(session, a);
  return { a, store, dir, session, askOwnClaude };
}

const ask = (session: object, question: string) => ASSISTANT_HANDLERS['assistant.ask'](session as never, question) as string;

describe('assistant.ask', () => {
  it('its runs are read-only; a plain chat’s are not', () => {
    const { a, session } = make();
    const id = ask(session, 'what broke the build?');
    expect(a.forRun(assistantChannel(id), ME)?.ask).toBe(true);
    expect(a.forRun(assistantChannel(a.newChat({ auto: true })), ME)?.ask).toBeUndefined();
  });

  it('keeps only the newest ASK_CHATS_KEPT Ask chats', async () => {
    const { a, session } = make();
    const first = ask(session, 'q0');
    for (let i = 1; i <= ASK_CHATS_KEPT; i++) ask(session, `q${i}`);
    await vi.waitFor(() => expect(a.chats().chats.filter((c) => c.ask)).toHaveLength(ASK_CHATS_KEPT));
    expect(a.chats().chats.some((c) => c.id === first)).toBe(false);
  });
});
