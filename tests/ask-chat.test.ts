import { mkdtempSync, readFileSync } from 'node:fs';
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
  it('starts a new Ask chat with the question, and opens it', () => {
    const { a, dir, session, askOwnClaude } = make();
    const id = ask(session, 'how did we fix the flaky tests?');
    expect(a.chats().active).toBe(id);
    expect(a.chats().chats.find((c) => c.id === id)).toMatchObject({ ask: true, channel: assistantChannel(id) });
    expect(askOwnClaude).toHaveBeenCalledWith('how did we fix the flaky tests?', assistantChannel(id));
    // Kept across restarts.
    const saved = JSON.parse(readFileSync(path.join(dir, 'chats.json'), 'utf8')) as { chats: Array<{ id: string; ask?: boolean }> };
    expect(saved.chats.find((c) => c.id === id)?.ask).toBe(true);
  });

  it('its runs are read-only; a plain chat’s are not', () => {
    const { a, session } = make();
    const id = ask(session, 'what broke the build?');
    expect(a.forRun(assistantChannel(id), ME)?.ask).toBe(true);
    expect(a.forRun(assistantChannel(a.newChat()), ME)?.ask).toBeUndefined();
  });

  it('is not refused by the Open chats limit, and does not count toward it', () => {
    const { a, store, session } = make();
    store.dispatch({ type: 'prefs', prefs: { chatLimit: 1 } } as never);
    // The first chat fills the limit already.
    expect(() => a.newChat()).toThrow(/your limit/);
    expect(() => ask(session, 'one')).not.toThrow();
    expect(() => ask(session, 'two')).not.toThrow();
  });

  it('says so when the agent could not be asked', () => {
    const { session, askOwnClaude } = make();
    askOwnClaude.mockReturnValueOnce(undefined);
    expect(() => ask(session, 'two')).toThrow(/couldn’t be asked/);
  });

  it('keeps only the newest ASK_CHATS_KEPT Ask chats', async () => {
    const { a, session } = make();
    const first = ask(session, 'q0');
    for (let i = 1; i <= ASK_CHATS_KEPT; i++) ask(session, `q${i}`);
    await vi.waitFor(() => expect(a.chats().chats.filter((c) => c.ask)).toHaveLength(ASK_CHATS_KEPT));
    expect(a.chats().chats.some((c) => c.id === first)).toBe(false);
  });
});
