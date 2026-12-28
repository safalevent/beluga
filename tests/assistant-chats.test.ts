import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacAssistant } from '../src/core/assistant/assistant.js';
import { pretendSystem } from '../src/core/gateway/demo-system.js';
import { isSecretPath } from '../src/core/shares.js';
import { Store, initialState } from '../src/core/store.js';
import { RefTable } from '../src/companion/files.js';
import { macViewFor } from '../src/companion/open-on-mac.js';
import { isMacTopic } from '../src/companion/protocol.js';
import { type ViewContext, phoneChannel, viewOf } from '../src/companion/views.js';
import { Body } from '../src/protocol.js';
import { ASSISTANT_CHANNEL, assistantChannel, assistantChatOf, isAssistant } from '../src/shared/assistant.js';

/**
 * The chats Your Mac keeps (a whale run's, Ask chats): one open (kept across restarts), each
 * deletable for good (its history gone from disk too, no archive); the single chat from before
 * BLG-102 becomes the first with nothing lost, ready to move into Chats.
 */

const ME = 'me';
const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-chats-'));

function make(dir = tmp(), claudeDir = tmp()) {
  const store = new Store(initialState('room', 'auto'));
  store.dispatch({ type: 'identity', selfId: ME, isHost: true, home: '/Users/k' });
  const a = new MacAssistant({ store, dir, selfId: () => ME, system: pretendSystem(), claudeDir });
  return { a, store, dir, claudeDir };
}

const say = (store: Store, channel: string, id: string, text: string): void => store.dispatch({ type: 'chat', id, from: ME, text, ts: 1, byAgent: false, channel });
const ids = (store: Store, channel: string): string[] => store.getState().log.filter((l) => l.channel === channel).map((l) => l.id);
const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

afterEach(() => vi.unstubAllEnvs());

describe('channels', () => {
  it('the first chat keeps mac:assistant; the others are mac:assistant:<id>', () => {
    expect(assistantChannel('main')).toBe(ASSISTANT_CHANNEL);
    expect(assistantChannel('ab12')).toBe('mac:assistant:ab12');
    expect(assistantChatOf('mac:assistant')).toBe('main');
    expect(assistantChatOf('mac:assistant:ab12')).toBe('ab12');
    expect(assistantChatOf('mac:assistant:main')).toBeUndefined();
    expect(assistantChatOf('mac:assistant:../x')).toBeUndefined();
    expect(isAssistant('ws:abc')).toBe(false);
    expect(isMacTopic('conv:mac:assistant:ab12')).toBe(true);
    expect(isMacTopic('conv:ws:ab12')).toBe(false);
  });

  it('their messages are valid bodies (else they never reach Claude)', () => {
    const parsed = (b: object) => (Body.parse(b) as { channel?: string }).channel;
    expect(parsed({ kind: 'chat', text: 'hi', channel: 'mac:assistant:ab12' })).toBe('mac:assistant:ab12');
    expect(() => Body.parse({ kind: 'chat', text: 'hi', channel: 'mac:assistant:AB/1' })).toThrow();
  });
});

describe('Your Mac’s chats', () => {
  it('moves the one chat from before into the first tab, nothing lost', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ sessionId: 'old-sess' }));
    writeFileSync(path.join(dir, 'history.json'), JSON.stringify([{ id: 'old1', type: 'chat', channel: ASSISTANT_CHANNEL, from: ME, name: 'me', text: 'hello from before', ts: 1, byAgent: false }]));
    const { a, store } = make(dir);
    expect(existsSync(path.join(dir, 'state.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'history.json'))).toBe(false);
    expect(json(path.join(dir, 'chats', 'main', 'state.json'))).toEqual({ sessionId: 'old-sess' });
    expect(json(path.join(dir, 'chats.json'))).toMatchObject({ chats: [{ id: 'main' }], active: 'main' });
    expect(ids(store, ASSISTANT_CHANNEL)).toEqual(['old1']);
    expect(a.place(ASSISTANT_CHANNEL).resume).toBe('old-sess');
    expect(store.getState().assistant).toMatchObject({ chats: [{ id: 'main', channel: ASSISTANT_CHANNEL }], active: 'main' });
    a.stop();
    // Again: nothing moves twice, nothing is lost.
    const again = make(dir);
    expect(ids(again.store, ASSISTANT_CHANNEL)).toEqual(['old1']);
    again.a.stop();
  });

  it('gives each chat its own work folder; one from before keeps the shared folder its session is in', () => {
    const dir = tmp();
    mkdirSync(path.join(dir, 'chats', 'old1234567'), { recursive: true });
    writeFileSync(path.join(dir, 'chats.json'), JSON.stringify({ chats: [{ id: 'old1234567', createdAt: 1 }], active: 'old1234567' }));
    const { a } = make(dir);
    expect(a.place(assistantChannel('old1234567')).cwd).toBe(a.workDir);
    const fresh = a.newChat({ ask: true });
    const own = a.place(assistantChannel(fresh)).cwd;
    expect(own).toBe(path.join(dir, 'chat-work', fresh));
    expect(existsSync(own)).toBe(true);
    a.stop();
    // Still its own after a restart.
    const again = make(dir);
    expect(again.a.dirOf(fresh)).toBe(own);
    expect(again.a.dirOf('old1234567')).toBe(again.a.workDir);
    again.a.stop();
  });

  it('its files stay secret to the phone, in their new places too', () => {
    vi.stubEnv('BELUGA_HOME', '/Users/k/.beluga');
    expect(isSecretPath('/Users/k/.beluga/assistant/chats.json')).toBe(true);
    expect(isSecretPath('/Users/k/.beluga/assistant/chats/main/history.json')).toBe(true);
    expect(isSecretPath('/Users/k/.beluga/assistant/chats/ab12/state.json')).toBe(true);
  });
});

describe('the phone', () => {
  const ctx = (): ViewContext => ({ refs: new RefTable(() => 'ref00001'), mac: { name: 'Mac', version: '1' }, outputs: () => [] });

  it('a chat Your Mac still has opens and takes a message; one that is gone does not open', () => {
    const { a, store } = make();
    const b = a.newChat({ ask: true });
    say(store, assistantChannel(b), 'b1', 'still here');
    const s = store.getState();
    expect(viewOf(s, ctx(), `conv:mac:assistant:${b}`)).toMatchObject({ canSend: true, turns: [expect.objectContaining({ id: 'b1' })] });
    expect(macViewFor(s, { topic: `conv:mac:assistant:${b}` })).toEqual({ kind: 'assistant', chat: b });
    // Ask your Mac with no chat yet: you can write, and on the Mac it is a new chat.
    expect(phoneChannel(s, ASSISTANT_CHANNEL)).toBe(ASSISTANT_CHANNEL);
    expect(viewOf(s, ctx(), 'conv:mac:assistant')).toMatchObject({ canSend: true });
    expect(macViewFor(s, { topic: 'conv:mac:assistant' })).toMatchObject({ kind: 'draft', projectId: 'chats' });
    a.stop();
  });
});
