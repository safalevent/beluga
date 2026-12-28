import { describe, expect, it } from 'vitest';
import { resolveChat, resolveChatText, resolveChatWhenKnown } from '../src/core/chat-links/resolve.js';
import { type DomainState, initialState } from '../src/core/store.js';
import { assistantChannel } from '../src/shared/assistant.js';
import { formatChatRef } from '../src/shared/chat-ref.js';

const ME = 'me-me-me-me-me-me-me-me-me-me-me0';
const FRIEND = 'friend-friend-friend-friend-frie';

const ws = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, projectId: 'p1', projectRoot: '/p', path: `/p/${id}`, kind: 'worktree', createdAt: 0, ...extra });

function stateWith(extra: Partial<Record<keyof DomainState, unknown>> = {}): DomainState {
  return {
    ...initialState('room'),
    selfId: ME,
    projectsLoaded: true,
    projects: [
      {
        id: 'p1',
        name: 'Beluga',
        root: '/p',
        workspaces: [
          ws('main1', 'main', { kind: 'main' }),
          ws('main2', 'main', { kind: 'main', movedTo: 'chat-1' }),
          ws('wt-1', 'add-auth'),
          ws('wt-2', 'old-work', { archived: true }),
          ws('chat-1', 'A chat', { kind: 'chat' }),
        ],
      },
    ],
    ...extra,
  } as unknown as DomainState;
}

const own = (channel: string) => ({ owner: ME, channel });

describe('resolveChat, your own worktrees and project chats', () => {
  it('finds an idle worktree', () => {
    expect(resolveChat(stateWith(), own('ws:wt-1'))).toEqual({
      ref: own('ws:wt-1'),
      title: 'add-auth',
      kind: 'worktree',
      state: 'idle',
      ownership: 'own',
      view: { kind: 'workspace', id: 'wt-1', tab: 'chat' },
    });
  });

  it('finds an archived worktree, with its title and a way to open it', () => {
    expect(resolveChat(stateWith(), own('ws:wt-2'))).toMatchObject({ title: 'old-work', state: 'archived', ownership: 'own', view: { kind: 'workspace', id: 'wt-2', tab: 'chat' } });
  });

  it('says a removed worktree is removed, with no title and nothing to open', () => {
    const got = resolveChat(stateWith(), own('ws:wt-gone'));
    expect(got).toMatchObject({ state: 'removed', ownership: 'own' });
    expect(got.title).toBeUndefined();
    expect(got.view).toBeUndefined();
  });
});

describe('resolveChat, Your Mac', () => {
  const chats = (...ids: string[]) => ({ assistant: { chats: ids.map((id) => ({ id, channel: assistantChannel(id), createdAt: 0 })), active: ids[0] } });

  it('says a deleted chat is removed, without falling back to the chat open now', () => {
    const got = resolveChat(stateWith(chats('a1b2')), own(assistantChannel('gone')));
    expect(got.state).toBe('removed');
    expect(got.view).toBeUndefined();
  });
});

describe('resolveChat, other people’s chats', () => {
  const shared = { shared: [{ owner: FRIEND, id: 'wt-9', name: 'their-work', project: 'Their app', role: 'contribute', share: 's' }] };

  it('finds a worktree shared with you', () => {
    expect(resolveChat(stateWith(shared), { owner: FRIEND, channel: 'ws:wt-9' })).toMatchObject({ title: 'their-work', kind: 'worktree', state: 'idle', ownership: 'shared', view: { kind: 'shared', owner: FRIEND, id: 'wt-9', tab: 'chat' } });
  });

  it('tells nothing of a chat you cannot read', () => {
    const got = resolveChat(stateWith(), { owner: FRIEND, channel: 'ws:wt-9' });
    expect(got).toEqual({ ref: { owner: FRIEND, channel: 'ws:wt-9' }, kind: 'worktree', state: 'removed', ownership: 'unknown' });
  });

  it('a friend’s worktree chat can be knocked on, and only that', () => {
    const friends = { network: { ...initialState('room').network, friends: [{ peerId: FRIEND, name: 'mia' }] } };
    const theirs = { owner: FRIEND, channel: 'ws:wt-9' };
    const mine = { id: 'ck_1', owner: FRIEND, name: 'mia', workspaceId: 'wt-9', at: Date.now() };
    expect(resolveChat(stateWith(friends), theirs).knock).toEqual({ name: 'mia' });
    expect(resolveChat(stateWith({ ...friends, myChatKnocks: [mine] }), theirs).knock).toEqual({ name: 'mia', waiting: 'ck_1' });
    expect(resolveChat(stateWith({ ...friends, ...shared }), theirs)).toMatchObject({ title: 'their-work', ownership: 'shared' });
    expect(resolveChat(stateWith(friends), { owner: FRIEND, channel: 'mac:assistant' }).knock).toBeUndefined();
    expect(resolveChat(stateWith(friends), { owner: 'someone-else-entirely-0000000000', channel: 'ws:wt-9' }).knock).toBeUndefined();
  });

  it('does not take your own chat for someone else’s with the same channel', () => {
    const got = resolveChat(stateWith(), { owner: FRIEND, channel: 'ws:wt-1' });
    expect(got.ownership).toBe('unknown');
    expect(got.title).toBeUndefined();
    expect(got.view).toBeUndefined();
    expect(resolveChat(stateWith(), { owner: FRIEND, channel: 'mac:assistant' }).ownership).toBe('unknown');
  });

  it('does not take a worktree shared by one friend for another’s', () => {
    expect(resolveChat(stateWith(shared), { owner: 'someone-else-entirely-0000000000', channel: 'ws:wt-9' }).ownership).toBe('unknown');
  });
});

describe('resolveChatText, what the API answers', () => {
  const on = (extra: Partial<Record<keyof DomainState, unknown>> = {}) => stateWith(extra);
  const text = formatChatRef(own('ws:wt-1'))!;

  it('answers nothing for a malformed ref', () => {
    expect(resolveChatText(on(), 'nonsense')).toBeUndefined();
    expect(resolveChatText(on(), `${ME}/room`)).toBeUndefined();
  });
});

describe('before the first scan of the projects', () => {
  const on = {};
  const scanning = (extra: Partial<Record<keyof DomainState, unknown>> = {}) => stateWith({ ...on, projects: [], projectsLoaded: false, ...extra });
  const text = formatChatRef(own('ws:wt-1'))!;

  /** A store as resolveChatWhenKnown reads one: state that changes, and who to tell. */
  function storeOf(first: DomainState) {
    let state = first;
    const told = new Set<() => void>();
    return {
      getState: () => state,
      subscribe: (fn: () => void) => (told.add(fn), () => void told.delete(fn)),
      set: (next: DomainState) => ((state = next), told.forEach((fn) => fn())),
      listeners: () => told.size,
    };
  }

  it('does not call your worktree removed', () => {
    expect(resolveChat(scanning(), own('ws:wt-1'))).toEqual({ ref: own('ws:wt-1'), kind: 'worktree', state: 'loading', ownership: 'own' });
  });

  it('the API answers once the scan is done, with the chat', async () => {
    const store = storeOf(scanning());
    const answer = resolveChatWhenKnown(store, text);
    store.set(stateWith(on));
    expect((await answer)?.title).toBe('add-auth');
    expect(store.listeners()).toBe(0);
  });
});

