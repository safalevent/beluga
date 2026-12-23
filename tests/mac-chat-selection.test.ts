import { describe, expect, it, vi } from 'vitest';
import { bulkTriage, chatSelectionStore, clickChat, emptyChatSelection, retainVisibleChats, runChatBatch, visibleChatIds } from '../packages/mac/src/layout/chat-selection.js';

describe('sidebar chat selection', () => {
  it('selects downward in visible sidebar order', () => {
    const order = ['a', 'b', 'c', 'd'];
    const clicked = clickChat(emptyChatSelection, order, 'b', 'open');
    expect(clicked.ids).toEqual([]);
    expect(clickChat(clicked, order, 'd', 'range').ids).toEqual(['b', 'c', 'd']);
  });

  it('excludes chats in folded projects and groups in both directions', () => {
    const order = visibleChatIds([
      { id: 'a' },
      { id: 'folded-project', folded: true },
      { id: 'b' },
      { id: 'folded-group', folded: true },
      { id: 'c' },
    ]);
    expect(clickChat({ anchor: 'a', ids: [] }, order, 'c', 'range').ids).toEqual(['a', 'b', 'c']);
    expect(clickChat({ anchor: 'c', ids: [] }, order, 'a', 'range').ids).toEqual(['a', 'b', 'c']);
    expect(clickChat({ anchor: 'a', ids: [] }, order, 'folded-project', 'range')).toEqual(emptyChatSelection);
  });

  it('picks the shortest range when a chat has a second row under its project', () => {
    const order = ['a', 'b', 'c', 'd', 'x', 'a', 'c'];
    expect(clickChat({ anchor: 'a', ids: [] }, order, 'c', 'range').ids).toEqual(['a', 'c']);
    expect(clickChat({ anchor: 'a', ids: ['a'] }, order, 'c', 'toggle').ids).toEqual(['a', 'c']);
  });

  it('removes folded or deleted chats from an existing selection and its anchor', () => {
    expect(retainVisibleChats({ anchor: 'a', ids: ['a', 'b', 'c'] }, ['b', 'c'])).toEqual({ ids: ['b', 'c'] });
    expect(clickChat({ anchor: 'gone', ids: [] }, ['a', 'b'], 'b', 'range')).toEqual({ anchor: 'b', ids: ['b'] });
    expect(clickChat(emptyChatSelection, ['a', 'b'], 'a', 'range')).toEqual({ anchor: 'a', ids: ['a'] });
  });
});

describe('bulk chat actions', () => {
  it('continues after rejected and unsuccessful actions and names every failure', async () => {
    const called: string[] = [];
    const chats = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Chat ${id}` }));
    const result = await runChatBatch(chats, async (chat) => {
      called.push(chat.id);
      if (chat.id === 'b') throw new Error('Permission denied');
      return chat.id !== 'c';
    });
    expect(called).toEqual(['a', 'b', 'c', 'd']);
    expect(result.succeeded).toEqual(['a', 'd']);
    expect(result.failed).toEqual([
      { id: 'b', name: 'Chat b', reason: 'Permission denied' },
      { id: 'c', name: 'Chat c', reason: 'The action did not complete.' },
    ]);
  });
});

describe('the sidebar selection during a batch', () => {
  const order = ['a', 'b', 'c', 'd', 'e', 'f'];
  const chats = (ids: readonly string[]) => ids.map((id) => ({ id, name: `Chat ${id}` }));

  it('keeps the batch selected while it runs, follows the anchor, and leaves the failed chats selected', async () => {
    const store = chatSelectionStore();
    store.click(order, 'a', 'open');
    store.click(order, 'c', 'range');
    expect(store.get().selection.ids).toEqual(['a', 'b', 'c']);

    const answers = new Map<string, (ok: boolean) => void>();
    const running = store.run(chats(store.get().selection.ids), (chat) => new Promise<boolean>((resolve) => answers.set(chat.id, resolve)));
    expect(store.get().busy).toBe(true);

    // A new range, a click elsewhere and Escape all wait: the batch's chats stay the selection.
    store.click(order, 'e', 'open');
    store.click(order, 'f', 'range');
    store.clear();
    expect(store.get().selection).toEqual({ anchor: 'e', ids: ['a', 'b', 'c'] });
    // A second batch can't start over the first.
    expect(await store.run(chats(['d']), async () => true)).toBeUndefined();

    // One chat at a time: each answers once the batch has reached it.
    const answer = async (id: string, ok: boolean): Promise<void> => {
      await vi.waitFor(() => expect(answers.has(id)).toBe(true));
      answers.get(id)!(ok);
    };
    await answer('a', true);
    await answer('b', false);
    expect(store.get().busy).toBe(true);
    await answer('c', true);
    const result = await running;

    expect(result?.failed.map((chat) => chat.id)).toEqual(['b']);
    expect(store.get()).toEqual({ busy: false, selection: { anchor: 'e', ids: ['b'] } });
    // After it, the anchor the user clicked during the batch starts the next range.
    store.click(order, 'f', 'range');
    expect(store.get().selection.ids).toEqual(['e', 'f']);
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

  describe('Cmd+click and mixed rows', () => {
    const order = ['chat-a', 'wt-b', 'chat-c', 'wt-d'];

    it('extends a range from the last Cmd+click', () => {
      const picked = clickChat(clickChat(emptyChatSelection, order, 'chat-a', 'open'), order, 'wt-b', 'toggle');
      expect(clickChat(picked, order, 'wt-d', 'range').ids).toEqual(['wt-b', 'chat-c', 'wt-d']);
    });
  });
});
