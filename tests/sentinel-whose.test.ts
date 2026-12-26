import { describe, expect, it } from 'vitest';
import { initialAppState } from '../src/client/screen.js';
import { conversations, workView } from '../src/companion/views.js';
import { botChannel } from '../src/core/sentinel/bot.js';
import { listWork } from '../src/core/assistant/assistant.js';
import { chatsToMention } from '../src/core/chat-links/resolve.js';
import { chatHits, chatRows } from '../src/core/chat-links/transcript.js';
import { isSentinelWork, projectsToFind, sentinelWork } from '../src/core/sentinel/whose.js';
import type { AppState } from '../src/core/store.js';
import type { Workspace } from '../src/workspaces/types.js';
import { conversationEntries } from '../packages/mac/src/layout/attention-model.js';
import { hasOwnRow, nestingOf } from '../packages/mac/src/layout/nesting.js';
import { snapshotOf } from '../packages/mac/src/machines/remote-work.js';

/** Which chats are a sentinel's and not yours, and that no list of yours has them (core/sentinel/whose.ts). */

const ws = (id: string, over: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'chat', projectRoot: '/p', path: '/p', createdAt: 1, projectId: 'p1', external: false, ...over }) as Workspace;
const thread = (parent: string) => ({ thread: { parent, parentTitle: '', task: '', owed: [] } }) as unknown as Partial<Workspace>;
const whale = { id: 'sn_a', name: 'Merges', steps: [], trigger: { kind: 'manual' }, notify: 'mac', icon: 'eye' };
/** No run is known here any more: only the work's own record says whose it is. */
const mark = { sentinel: { id: 'sn_a', runId: 'run_gone' } };
const work = [
  ws('mine'),
  ws('run', mark),
  ws('its-thread', { kind: 'worktree', ...thread('ws:run') }),
  ws('its-worktree', { kind: 'worktree', chat: 'run' }),
  ws('asked-in-its-chat', { kind: 'worktree', ...thread(botChannel('sn_a')) }),
  ws('on-a-factory', { askedBy: { kind: 'member', id: 'team:sn_b:me', name: 'B', sentinel: true } }),
  ws('it-wrote-here', { sentinel: { id: 'sn_a', wroteIn: true } }),
  ws('for-mine', { kind: 'worktree', chat: 'mine', ...mark }),
  ws('my-fork', { kind: 'worktree', forkedFrom: 'run', ...mark }),
];
const THEIRS = ['run', 'its-thread', 'its-worktree', 'asked-in-its-chat', 'on-a-factory'];
const state = (over: { items?: unknown[]; approvals?: string[] } = {}): AppState => {
  const s = initialAppState('room');
  return {
    ...s,
    projects: [{ id: 'p1', name: 'api', root: '/p', base: 'main', workspaces: work }],
    sentinel: { ...s.sentinel, enabled: true, items: over.items ?? [whale] },
    approvals: (over.approvals ?? []).map((channel) => ({ id: channel, kind: 'tool', title: 'Bash', detail: '', channel })),
  } as unknown as AppState;
};
const entries = (s: AppState): string[] => conversationEntries(s).map((e) => e.channel);

describe('what a sentinel had made', () => {
  it('is its own by the work’s own record; your chats, what is made for them and your forks stay yours', () => {
    const s = state();
    expect([...sentinelWork(s).keys()].map((c) => c.slice(3)).sort()).toEqual([...THEIRS].sort());
    expect(isSentinelWork(s, 'ws:it-wrote-here')).toBe(false);
  });

  it('is in no list of yours: the Inbox, a project’s rows, another computer’s sidebar and the phone', () => {
    const s = state();
    const yours = ['mine', 'it-wrote-here', 'my-fork'];
    expect(entries(s).sort()).toEqual(yours.map((id) => `ws:${id}`).sort());
    expect(work.filter((w) => hasOwnRow(nestingOf(s), w.id)).map((w) => w.id).filter((id) => THEIRS.includes(id))).toEqual([]);
    const there = snapshotOf(s);
    expect(there.projects[0]!.workspaces.map((w) => w.id).filter((id) => THEIRS.includes(id))).toEqual([]);
    expect([...(there.ofSentinels ?? [])].sort()).toEqual([...THEIRS].sort());
    const phone = JSON.stringify(workView(s));
    expect(THEIRS.filter((id) => phone.includes(`conv:ws:${id}"`))).toEqual([]);
    expect(phone).toContain('conv:ws:mine"');
    // The phone can still open them.
    expect(conversations(s).map((c) => c.channel)).toContain('ws:run');
  });

  it('comes to you when it asks something: as the sentinel’s, or as itself when that sentinel is gone', () => {
    expect(entries(state({ approvals: ['ws:run'] }))).toContain('sentinel:sn_a');
    expect(entries(state({ approvals: ['ws:run'] }))).not.toContain('ws:run');
    expect(entries(state({ approvals: ['ws:run'], items: [] }))).toContain('ws:run');
    expect(snapshotOf(state({ approvals: ['ws:run'] })).projects[0]!.workspaces.map((w) => w.id)).toContain('run');
  });

  it('its own working chats are found and offered nowhere, the worktrees it opened still are', () => {
    const HIDDEN = ['run', 'on-a-factory'];
    const me = 'me-me-me-me-me-me-me-me-me-me-me0';
    const log = work.map((w) => ({ id: `said-${w.id}`, type: 'chat', channel: `ws:${w.id}`, from: 'me', name: 'Me', text: 'summary of the merges', ts: 1, byAgent: false }));
    const s = { ...state(), selfId: me, projectsLoaded: true, log } as unknown as AppState;
    const rest = work.map((w) => w.id).filter((id) => !HIDDEN.includes(id)).sort();
    const idOf = (ref: string): string => ref.slice(ref.indexOf('ws:') + 3);
    expect(projectsToFind(s)[0]!.workspaces.map((w) => w.id).sort()).toEqual(rest);
    expect(chatsToMention(s, 'room').map((c) => idOf(c.ref)).sort()).toEqual(rest);
    const tools = (here: string) => ({ state: () => s, requester: me, here, chain: () => ({ chainId: 'c', hop: 0 }) });
    expect(chatRows(tools('ws:none'), {}).map((c) => idOf(c.ref)).sort()).toEqual(rest);
    expect(chatHits(tools('ws:none'), 'merges', {}).map((c) => idOf(c.ref)).sort()).toEqual(rest);
    expect(listWork(s)).toContain('id its-worktree');
    expect(listWork(s)).not.toContain('id run');
    // The sentinel's own agent still finds what its runs said.
    expect(listWork(s, botChannel('sn_a'))).toContain('id run');
    expect(chatRows(tools(botChannel('sn_a')), {}).map((c) => idOf(c.ref))).toContain('run');
  });
});
