import { describe, expect, it } from 'vitest';
import { chatJumpState } from '../src/ui/chat-jump.js';

const rows = [
  { id: 'a', ts: 10 },
  { id: 'b', ts: 20 },
  { id: 'c', ts: 20 },
  { id: 'd', ts: 30 },
];
const jump = { channel: 'ws:1', ts: 20, at: 1000 };

describe('chatJumpState', () => {
  it('finds the row by its item id, whatever its time', () => {
    expect(chatJumpState({ ...jump, id: 'c', ts: 999 }, 'ws:1', rows, 1001)).toEqual({ state: 'go', index: 2 });
  });

  it('says a message is lost only when it is older than the oldest row the chat has', () => {
    expect(chatJumpState({ ...jump, id: 'gone', ts: 5 }, 'ws:1', rows, 1001)).toEqual({ state: 'lost' });
    expect(chatJumpState({ ...jump, ts: 5 }, 'ws:1', rows, 1001)).toEqual({ state: 'lost' });
  });
});

