import { describe, expect, it } from 'vitest';
import { Body } from '../src/protocol.js';

// Emoji reactions in the room's group chat and in workspace chats (BLG-702): the `chat_react` body.

describe('the chat_react body and the log', () => {
  it('is checked at the boundary', () => {
    const ok = { kind: 'chat_react', channel: 'room', to: 'kay:abc-123-def', e: '👍', on: true, at: 5 };
    expect(Body.safeParse(ok).success).toBe(true);
    expect(Body.safeParse({ ...ok, e: 'thumbs' }).success).toBe(false);
    expect(Body.safeParse({ ...ok, e: '👍'.repeat(20) }).success).toBe(false);
    expect(Body.safeParse({ ...ok, to: 'has spaces' }).success).toBe(false);
    expect(Body.safeParse({ ...ok, channel: 'nowhere' }).success).toBe(false);
    // A chat with its own id; an older Mac's has none and still parses.
    expect(Body.safeParse({ kind: 'chat', text: 'hi', mid: 'abc-123-def' }).success).toBe(true);
    expect(Body.safeParse({ kind: 'chat', text: 'hi' }).success).toBe(true);
    expect(Body.safeParse({ kind: 'chat', text: 'hi', mid: 'bad id!' }).success).toBe(false);
  });
});
