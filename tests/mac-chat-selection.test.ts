import { describe, expect, it } from 'vitest';
import { bulkTriage, clickChat, emptyChatSelection, retainVisibleChats } from '../packages/mac/src/layout/chat-selection.js';

describe('sidebar chat selection', () => {
  it('removes folded or deleted chats from an existing selection and its anchor', () => {
    expect(retainVisibleChats({ anchor: 'a', ids: ['a', 'b', 'c'] }, ['b', 'c'])).toEqual({ ids: ['b', 'c'] });
    expect(clickChat({ anchor: 'gone', ids: [] }, ['a', 'b'], 'b', 'range')).toEqual({ anchor: 'b', ids: ['b'] });
    expect(clickChat(emptyChatSelection, ['a', 'b'], 'a', 'range')).toEqual({ anchor: 'a', ids: ['a'] });
  });
});

describe('selected rows as one box', () => {
  describe('bulk triage of picked chats', () => {
    const picked = [
      { channel: 'ws:inbox', category: 'active' as const },
      { channel: 'ws:busy', category: 'working' as const },
      { channel: 'ws:asks', category: 'active' as const, refusal: 'It waits on you' },
      { channel: 'ws:later', category: 'snoozed' as const },
      { channel: 'ws:done', category: 'settled' as const },
    ];

    it('sends each action only to the chats it applies to', () => {
      expect(bulkTriage(picked, true)).toEqual({
        later: ['ws:inbox', 'ws:busy', 'ws:asks', 'ws:done'],
        showAgain: ['ws:later'],
        settle: ['ws:inbox', 'ws:busy', 'ws:later'],
        unsettle: ['ws:done'],
      });
    });
  });
});
